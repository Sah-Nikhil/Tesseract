//! v0.32 D13: the inbound UDP rule for direct phone connections.

// Off Windows only `rule_state` and `allow_elevated`'s stand-ins run; the judging is
// still compiled (and tested) there.
#![cfg_attr(not(windows), allow(dead_code))]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

pub const RULE_NAME: &str = "Tesseract direct phone connections";

/// What the "Direct connections" row says. Phones sync through the relay in every state
/// but `Allowed`, so none of them is an error.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RuleState {
    /// Inbound UDP for this program gets through on every network type the desktop is on
    /// now: an enabled allow rule for it (whatever the rule is called; D13, amended
    /// 2026-10-19: Windows' own prompt names its rule after the app), or that network
    /// type's firewall is off or lets everything in.
    Allowed,
    /// This program's allow rule for private networks is there but turned off.
    Disabled,
    /// No allow rule for this program covers the private network the desktop is on.
    Missing,
    /// The private networks are covered (or there are none) and a Public one isn't. The
    /// rule stays private-only by decision, so the fix is marking that network Private in
    /// Windows, not another rule.
    PublicNetwork,
    /// A block rule for this program covers the private network. Windows lets a block win
    /// over any allow, so Allow replaces it (`AllowKind::ReplaceBlock`, decided 2026-10-19).
    /// Only when Allow's delete is sure to take every such rule; otherwise `BlockedByRule`.
    Blocked,
    /// A block rule for this program covers the private network, and Allow's delete
    /// (`protocol=UDP`, the program's exact path) might not remove it: a rule for any
    /// protocol (the New Inbound Rule wizard's default), one stored as `%ProgramFiles%\...`
    /// or under another spelling of the path, or one Allow already failed to replace
    /// (review r6, M1). No Allow, so no UAC prompt that changes nothing.
    BlockedByRule,
    /// Windows refuses every inbound connection on the private network whatever the rules
    /// say: "Block all incoming connections" is on, or a policy ignores rules made on this
    /// PC. No rule can change that, so there is no Allow.
    InboundBlocked,
    /// The desktop is only on a domain (work) network. D13's rule is private-only, and
    /// an organisation's network is its policy's business, so the row asks nothing.
    OtherNetwork,
    #[cfg_attr(windows, allow(dead_code))] // Constructed only by the non-Windows branch.
    NotApplicable,
    Unknown(String),
}

/// Reads the firewall through its own COM object (`INetFwPolicy2`, in-process, no admin
/// rights, no child process) and judges it for this program (`judge`). Takes a few
/// milliseconds. Any COM failure becomes `Unknown`, which keeps Allow on offer.
pub fn rule_state() -> RuleState {
    read().state
}

/// `rule_state`, with the block rules that decided it, for `after_allow`.
#[cfg(windows)]
pub fn read() -> Judged {
    let exe = match std::env::current_exe() {
        Ok(path) => path,
        Err(e) => return Judged::unknown(format!("find desktop executable: {e}")),
    };
    match read_listing() {
        Ok(listing) => {
            let unreplaceable = {
                let mut remembered = UNREPLACEABLE.lock().unwrap_or_else(|e| e.into_inner());
                forget_gone(&mut remembered, &listing);
                remembered.clone()
            };
            judge(&listing, &exe, |name| std::env::var(name).ok(), canonical, &unreplaceable)
        }
        Err(e) => Judged::unknown(format!("Windows Firewall couldn't be read: {e}")),
    }
}

#[cfg(not(windows))]
pub fn read() -> Judged {
    Judged { state: RuleState::NotApplicable, winning_blocks: Vec::new() }
}

/// Block rules that `AllowKind::ReplaceBlock` ran against and left in place (review r7,
/// M1): one in a store `netsh`'s delete doesn't reach (a Group Policy's), or written in a
/// way `judge`'s guess at that delete got wrong. While one is still listed, `judge` counts
/// it as not replaceable, so the row says `blockedByRule` on every later read too, not
/// only in Allow's own answer, and doesn't offer one UAC prompt per click that changes
/// nothing. Kept in memory only: after a restart Allow is tried once more.
///
/// Nothing tells a policy's rule apart up front: `INetFwRule` (and `INetFwRule2`/`3`)
/// carries no store or origin, and matching the policy's own registry copy
/// (`HKLM\SOFTWARE\Policies\Microsoft\WindowsFirewall\FirewallRules`) to a listed rule
/// would mean matching its names and paths as two different spellings, while Intune's
/// rules sit somewhere else again. One failed Allow is the reliable test.
static UNREPLACEABLE: std::sync::Mutex<BTreeSet<ListedRule>> = std::sync::Mutex::new(BTreeSet::new());

/// Drops the remembered rules the firewall no longer lists: once such a rule is gone (or
/// changed), Allow is worth trying again.
fn forget_gone(remembered: &mut BTreeSet<ListedRule>, listing: &Listing) {
    remembered.retain(|rule| listing.rules.contains(rule));
}

/// The firewall's answer, as `read_listing` gets it from `INetFwPolicy2`. Every field is
/// a number or a path, never a label, so a localized Windows reads exactly like an English
/// one (the `netsh` labels this once parsed are translated).
pub(crate) struct Listing {
    /// `CurrentProfileTypes`: a bit set of the active networks' types (Domain 1, Private
    /// 2, Public 4). `netsh advfirewall show currentprofile` can't give this: it prints
    /// only one profile.
    pub active: u32,
    pub domain: ProfileSwitches,
    pub private: ProfileSwitches,
    pub public: ProfileSwitches,
    /// Every inbound rule that names a program.
    pub rules: Vec<ListedRule>,
    /// How many rules the firewall listed in all, inbound or not, with a program or not.
    /// Only the live test reads it: past 64 proves the batch loop went on.
    #[cfg_attr(not(test), allow(dead_code))]
    pub listed: usize,
}

/// One network type's own switches (Windows Defender Firewall → that profile's settings).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ProfileSwitches {
    pub firewall_enabled: bool,
    /// "Block all incoming connections, including those in the list of allowed apps".
    pub block_all_inbound: bool,
    /// The default for inbound traffic no rule matches is Allow (Windows' own is Block).
    pub default_inbound_allow: bool,
    /// A Group Policy says rules made on this PC don't apply on this network type
    /// (`ignores_local_rules`).
    pub local_rules_ignored: bool,
}

/// Group Policy's per-network-type `AllowLocalPolicyMerge` (`policy_merge_value`): only an
/// explicit 0 makes Windows ignore rules made on this PC (review r6, L1). Unset, which is
/// every home PC and many managed ones, means they apply.
///
/// `INetFwPolicy2::LocalPolicyModifyState` may answer `GP_OVERRIDE` whenever a policy sets
/// the firewall at all, and judged on that, a managed laptop at home would read
/// `inboundBlocked` and lose an Allow that works. A policy pushed by MDM (Intune) keeps its
/// own copy elsewhere and isn't read: there local rules count as applying, which at worst
/// offers an Allow that doesn't help (privacy and security never at the cost of friction).
pub(crate) fn ignores_local_rules(allow_local_policy_merge: Option<u32>) -> bool {
    allow_local_policy_merge == Some(0)
}

/// `HKLM\SOFTWARE\Policies\Microsoft\WindowsFirewall\<profile>\AllowLocalPolicyMerge`, the
/// DWORD Group Policy writes. `None` when it isn't set. Reading it needs no admin rights.
#[cfg(windows)]
fn policy_merge_value(profile_key: &str) -> Option<u32> {
    use windows::core::{w, HSTRING};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD};

    let key = HSTRING::from(format!(r"SOFTWARE\Policies\Microsoft\WindowsFirewall\{profile_key}"));
    let mut value = 0_u32;
    let mut size = std::mem::size_of::<u32>() as u32;
    let read = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            &key,
            w!("AllowLocalPolicyMerge"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut value as *mut u32 as *mut std::ffi::c_void),
            Some(&mut size),
        )
    };
    (read == ERROR_SUCCESS).then_some(value)
}

/// One inbound rule with a program, as listed. Every field together is the rule's identity
/// for `UNREPLACEABLE` (the firewall gives a rule no id of its own).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct ListedRule {
    pub enabled: bool,
    pub allow: bool,
    pub protocol: u32,
    pub profiles: u32,
    pub local_ports: String,
    pub service: String,
    pub program: String,
    pub name: String,
    /// The rule's other conditions (review r7, M3), as `INetFwRule` gives them: `*` (or
    /// empty) for any address or port, `All` for every interface type.
    pub remote_addresses: String,
    pub local_addresses: String,
    pub remote_ports: String,
    /// How many network adapters the rule is limited to; 0 is every adapter.
    pub interfaces: u32,
    pub interface_types: String,
}

impl ListedRule {
    /// No condition beyond program, protocol and profile narrows the rule, so it applies
    /// to a phone's traffic whatever address, port or adapter that arrives on (`judge`).
    fn unrestricted(&self) -> bool {
        let any = |s: &str| matches!(s.trim(), "" | "*");
        any(&self.local_ports)
            && any(&self.remote_addresses)
            && any(&self.local_addresses)
            && any(&self.remote_ports)
            && self.interfaces == 0
            && (self.interface_types.trim().is_empty() || self.interface_types.trim().eq_ignore_ascii_case("all"))
    }
}

/// `read_listing`'s COM calls. `CoInitializeEx` runs on the calling thread (a
/// `spawn_blocking` worker); the guard undoes it on every return.
#[cfg(windows)]
fn read_listing() -> Result<Listing, String> {
    use windows::core::Interface as _;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::NetworkManagement::WindowsFirewall::{
        INetFwPolicy2, INetFwRule, NetFwPolicy2, NET_FW_ACTION_ALLOW, NET_FW_PROFILE2_DOMAIN,
        NET_FW_PROFILE2_PRIVATE, NET_FW_PROFILE2_PUBLIC, NET_FW_PROFILE_TYPE2, NET_FW_RULE_DIR_IN,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Ole::{IEnumVARIANT, SafeArrayGetLBound, SafeArrayGetUBound};
    use windows::Win32::System::Variant::{VariantClear, VARIANT, VT_ARRAY, VT_DISPATCH};

    struct Com(bool);
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }
    // S_OK and S_FALSE (this thread already joined the MTA) each need a CoUninitialize.
    // RPC_E_CHANGED_MODE means the thread already has a single-threaded apartment, which
    // the firewall object works in too; that one isn't ours to close.
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let _com = if hr.is_ok() {
        Com(true)
    } else if hr == RPC_E_CHANGED_MODE {
        Com(false)
    } else {
        return Err(format!("start COM: {}", windows::core::Error::from(hr)));
    };

    let policy: INetFwPolicy2 = unsafe { CoCreateInstance(&NetFwPolicy2, None, CLSCTX_INPROC_SERVER) }
        .map_err(|e| format!("open the firewall policy: {e}"))?;
    let switches = |p: NET_FW_PROFILE_TYPE2, policy_key: &str| -> windows::core::Result<ProfileSwitches> {
        unsafe {
            Ok(ProfileSwitches {
                firewall_enabled: policy.get_FirewallEnabled(p)?.0 != 0,
                block_all_inbound: policy.get_BlockAllInboundTraffic(p)?.0 != 0,
                default_inbound_allow: policy.get_DefaultInboundAction(p)? == NET_FW_ACTION_ALLOW,
                local_rules_ignored: ignores_local_rules(policy_merge_value(policy_key)),
            })
        }
    };
    let read = |e: windows::core::Error| format!("read the firewall settings: {e}");
    let active = unsafe { policy.CurrentProfileTypes() }.map_err(read)? as u32;
    let domain = switches(NET_FW_PROFILE2_DOMAIN, "DomainProfile").map_err(read)?;
    let private = switches(NET_FW_PROFILE2_PRIVATE, "PrivateProfile").map_err(read)?;
    let public = switches(NET_FW_PROFILE2_PUBLIC, "PublicProfile").map_err(read)?;

    let read = |e: windows::core::Error| format!("list the firewall rules: {e}");
    let items: IEnumVARIANT = unsafe { policy.Rules().and_then(|r| r._NewEnum()) }
        .and_then(|e| e.cast())
        .map_err(read)?;
    // `Interfaces` is a `VARIANT`: empty for every adapter, else an array of adapter
    // names. Only how many there are matters here. Cleared after, as every `VARIANT` is.
    let interface_count = |rule: &INetFwRule| -> windows::core::Result<u32> {
        unsafe {
            let mut list = rule.Interfaces()?;
            let inner = &list.Anonymous.Anonymous;
            let count = if inner.vt.0 & VT_ARRAY.0 == 0 || inner.Anonymous.parray.is_null() {
                0
            } else {
                let array = inner.Anonymous.parray;
                match (SafeArrayGetLBound(array, 1), SafeArrayGetUBound(array, 1)) {
                    (Ok(low), Ok(high)) => (high - low + 1).max(0) as u32,
                    // An array that can't be measured still limits the rule.
                    _ => 1,
                }
            };
            let _ = VariantClear(&mut list);
            Ok(count)
        }
    };
    // One rule out of a `VARIANT` the enumerator filled: `None` for an outbound rule or
    // one without a program, which can't be this program's inbound rule.
    let rule_of = |slot: &VARIANT| -> windows::core::Result<Option<ListedRule>> {
        unsafe {
            let inner = &slot.Anonymous.Anonymous;
            if inner.vt != VT_DISPATCH {
                return Ok(None);
            }
            let Some(dispatch) = &*inner.Anonymous.pdispVal else { return Ok(None) };
            let rule: INetFwRule = dispatch.cast()?;
            if rule.Direction()? != NET_FW_RULE_DIR_IN {
                return Ok(None);
            }
            let program = rule.ApplicationName()?.to_string();
            if program.is_empty() {
                return Ok(None);
            }
            Ok(Some(ListedRule {
                enabled: rule.Enabled()?.0 != 0,
                allow: rule.Action()? == NET_FW_ACTION_ALLOW,
                protocol: rule.Protocol()? as u32,
                profiles: rule.Profiles()? as u32,
                local_ports: rule.LocalPorts()?.to_string(),
                service: rule.ServiceName()?.to_string(),
                program,
                name: rule.Name()?.to_string(),
                remote_addresses: rule.RemoteAddresses()?.to_string(),
                local_addresses: rule.LocalAddresses()?.to_string(),
                remote_ports: rule.RemotePorts()?.to_string(),
                interfaces: interface_count(&rule)?,
                interface_types: rule.InterfaceTypes()?.to_string(),
            }))
        }
    };
    let mut rules = Vec::new();
    let mut listed = 0;
    loop {
        let mut batch: [VARIANT; 64] = std::array::from_fn(|_| VARIANT::default());
        let mut fetched = 0_u32;
        // S_FALSE (fewer than asked for: the end) is a success too.
        unsafe { items.Next(&mut batch, &mut fetched) }.ok().map_err(read)?;
        listed += fetched as usize;
        let mut result = Ok(());
        for slot in batch.iter_mut().take(fetched as usize) {
            if result.is_ok() {
                match rule_of(slot) {
                    Ok(Some(rule)) => rules.push(rule),
                    Ok(None) => {}
                    Err(e) => result = Err(e),
                }
            }
            // Releases the rule the enumerator handed over, read or not.
            let _ = unsafe { VariantClear(slot) };
        }
        result.map_err(read)?;
        if (fetched as usize) < batch.len() {
            break;
        }
    }
    Ok(Listing { active, domain, private, public, rules, listed })
}

/// `judge`'s `canon` on a real machine: where the file really is (8.3 short names and
/// junctions resolved), normalized like a rule's path. `None` when it doesn't exist, and,
/// without asking, for a `\\` path: a rule for a program on a dead network share would hold
/// the read for tens of seconds while Windows tries to reach it (review r6).
fn canonical(path: &str) -> Option<String> {
    if path.starts_with(r"\\") {
        return None;
    }
    let real = std::fs::canonicalize(path).ok()?;
    Some(normalize_path(&real.to_string_lossy(), &|_| None))
}

/// Windows' own `System32`, from `GetSystemDirectoryW`, for both programs Allow elevates
/// (`cmd.exe`, and the `netsh.exe` it runs). Never `PATH`, and never `%SystemRoot%`: the
/// environment is whatever launched the desktop, and a `SystemRoot` pointing at a folder
/// the user can write would put that folder's `cmd.exe` behind the UAC prompt (review r7,
/// M2).
#[cfg(windows)]
fn system_dir() -> Result<PathBuf, String> {
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    system_dir_from(|buffer| unsafe { GetSystemDirectoryW(Some(buffer)) })
}

/// `system_dir` over `read`, which fills a buffer the way `GetSystemDirectoryW` does: the
/// length written (no terminating null), the size needed (with it) when the buffer is too
/// small, or 0 on failure. Refuses rather than guesses.
fn system_dir_from(read: impl Fn(&mut [u16]) -> u32) -> Result<PathBuf, String> {
    let mut buffer = vec![0_u16; 260];
    for _ in 0..3 {
        let written = read(&mut buffer) as usize;
        if written == 0 {
            return Err("Windows didn't say where its own tools are".into());
        }
        if written < buffer.len() {
            let dir = String::from_utf16(&buffer[..written])
                .map(PathBuf::from)
                .map_err(|_| "Windows' system folder has an unreadable name".to_owned())?;
            return if dir.is_absolute() {
                Ok(dir)
            } else {
                Err(format!("Windows' system folder isn't a full path ({})", dir.display()))
            };
        }
        buffer.resize(written, 0);
    }
    Err("Windows' system folder kept growing while it was read".into())
}

/// Which rules Allow deletes before it adds the D13 rule.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AllowKind {
    /// Our rule, by name: the uninstaller's delete. Every state but `Blocked`.
    OurRule,
    /// Every inbound UDP rule for this program, block rules included (`Blocked`; decided
    /// 2026-10-19, user: Allow replaces a block rule). `netsh` can't delete by action, so
    /// a Windows-prompt allow rule for this program goes too, and with it any Public
    /// coverage it gave: afterwards a Public network reads `PublicNetwork`, as D13 intends.
    /// Other programs' rules are untouched.
    ReplaceBlock,
}

impl AllowKind {
    /// Chosen in Rust from the state read just before the prompt, never by the UI.
    pub fn for_state(state: &RuleState) -> Self {
        match state {
            RuleState::Blocked => AllowKind::ReplaceBlock,
            _ => AllowKind::OurRule,
        }
    }
}

/// D13's **Allow** (the Settings row and the first-phone question): one elevated `cmd.exe`
/// (one UAC prompt) that deletes rules for `exe` (`kind`) and then adds ours. Returns the
/// program to elevate and its parameters; never runs anything, so a test can check the
/// exact command.
///
/// Delete-then-add makes Allow idempotent without trusting the read: when the firewall
/// can't be read `rule_state` answers `Unknown` even if the right rule exists, the button
/// stays offered, and a plain `add` (Stage B review, round 2) put one more duplicate rule
/// in on every click. `OurRule`'s delete takes every rule with our name, direction,
/// program and protocol, duplicates included, and is the uninstaller's own delete. It is
/// scoped to this program on purpose: a test desktop's Allow must not remove the
/// installed app's rule, which has the same name. The two are joined with `&`, which runs
/// the add whether or not the delete found anything ("No rules match" fails the delete),
/// and `cmd` exits with the add's code.
///
/// Quoting is `cmd`'s, not the C runtime's: `/s /c "..."` strips only the outer pair of
/// quotes and runs the rest as typed, and inside quotes `&`, `(`, `)` and spaces in a path
/// are plain text. `/d` skips any AutoRun command and `/v:off` keeps `!` literal. `%` can't
/// be made literal inside quotes, so a program path holding one is refused rather than
/// risk `cmd` expanding part of it. The `OurRule` delete is the uninstaller's command
/// (`installer-hooks.nsh`; a test compares them). The add has no installer twin: since
/// D13's 2026-10-19 amendment the installer adds no rule.
pub(crate) fn allow_command(
    system_dir: &Path,
    exe: &Path,
    kind: AllowKind,
) -> Result<(PathBuf, String), String> {
    let exe = exe.to_string_lossy();
    if exe.contains('%') || exe.contains('"') {
        return Err(format!(
            "Tesseract runs from a folder whose path can't be passed to the firewall command \
             safely ({exe}). Add an inbound UDP rule for that program on private networks by hand."
        ));
    }
    let netsh = system_dir.join("netsh.exe");
    let netsh = netsh.display();
    let name = match kind {
        AllowKind::OurRule => format!(r#""{RULE_NAME}""#),
        AllowKind::ReplaceBlock => "all".to_owned(),
    };
    let delete = format!(
        r#""{netsh}" advfirewall firewall delete rule name={name} dir=in program="{exe}" protocol=UDP"#
    );
    let add = format!(
        r#""{netsh}" advfirewall firewall add rule name="{RULE_NAME}" dir=in action=allow program="{exe}" enable=yes protocol=UDP profile=private"#
    );
    Ok((system_dir.join("cmd.exe"), format!(r#"/d /v:off /s /c "{delete} & {add}""#)))
}

/// `HRESULT_FROM_WIN32(ERROR_CANCELLED)`: the user picked No at the UAC prompt.
const UAC_DECLINED: i32 = 0x8007_04C7_u32 as i32;

/// What `elevate` did. Either way the caller reads the state again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Elevation {
    /// Nothing ran: "No" at the UAC prompt, or no Windows Firewall to change.
    NothingRan,
    /// The delete-then-add of this kind ran and `cmd` exited 0.
    Ran(AllowKind),
}

/// Stage B review r5 (L2): "No" at the UAC prompt is a normal "not now", not an error: the
/// caller reads the state again (no toast; the row still offers Allow). Any other failure
/// to elevate stays an error.
fn after_failed_elevation(code: i32, message: &str) -> Result<Elevation, String> {
    if code == UAC_DECLINED || code == 1223 {
        Ok(Elevation::NothingRan)
    } else {
        Err(format!("elevate the firewall command: {message}"))
    }
}

/// The row's answer after Allow, from what ran and the state read afterwards. A block rule
/// that survives `ReplaceBlock` is one its delete can't reach (`judge` should have said
/// `BlockedByRule` already, but its match is a guess at netsh's): offering Allow again
/// would mean one UAC prompt per click and nothing changing (review r6, M1). Those rules
/// go into `UNREPLACEABLE`, so the next read says the same (review r7, M1).
pub fn after_allow(ran: Elevation, reread: Judged) -> RuleState {
    remember_unreplaced(ran, reread, &mut UNREPLACEABLE.lock().unwrap_or_else(|e| e.into_inner()))
}

fn remember_unreplaced(ran: Elevation, reread: Judged, unreplaceable: &mut BTreeSet<ListedRule>) -> RuleState {
    match (ran, reread.state) {
        (Elevation::Ran(AllowKind::ReplaceBlock), RuleState::Blocked) => {
            unreplaceable.extend(reread.winning_blocks);
            RuleState::BlockedByRule
        }
        (_, state) => state,
    }
}

/// Windows asks for elevation once and waits for the delete-then-add (`allow_command`).
/// `kind` comes from the state read just before (`AllowKind::for_state`); the caller reads
/// the rules back and passes both to `after_allow`. Waits as long as the UAC prompt stays
/// open, so the caller puts no time limit on it.
#[cfg(windows)]
pub fn elevate(kind: AllowKind) -> Result<Elevation, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};

    let exe = std::env::current_exe().map_err(|e| format!("find desktop executable: {e}"))?;
    // A program-scoped rule also covers the port-0 fallback. The parameters go to `cmd` as
    // one ShellExecute parameter string.
    let (program, args) = allow_command(&system_dir()?, &exe, kind)?;
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let verb = wide("runas");
    let file = wide(&program.to_string_lossy());
    let params = wide(&args);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: 0,
        ..Default::default()
    };
    unsafe {
        if let Err(e) = ShellExecuteExW(&mut info) {
            return after_failed_elevation(e.code().0, &e.to_string());
        }
        let wait = WaitForSingleObject(info.hProcess, INFINITE);
        let mut exit_code = 0_u32;
        let result = if wait == WAIT_OBJECT_0 {
            GetExitCodeProcess(info.hProcess, &mut exit_code)
                .map_err(|e| format!("read the elevated firewall command's result: {e}"))
        } else {
            Err(format!("wait for the elevated firewall command: {wait:?}"))
        };
        let _ = CloseHandle(info.hProcess);
        result?;
        if exit_code != 0 {
            return Err(format!("adding the firewall rule failed: netsh exited with code {exit_code}"));
        }
    }
    Ok(Elevation::Ran(kind))
}

#[cfg(not(windows))]
pub fn elevate(_kind: AllowKind) -> Result<Elevation, String> {
    Ok(Elevation::NothingRan)
}

/// `RuleState::Unknown`'s reason when the firewall read doesn't come back in time
/// (`server::firewall_state`, review r6, L4).
pub const NO_ANSWER: &str = "Windows Firewall didn't answer in time";

const PROFILE_DOMAIN: u32 = 1;
const PROFILE_PRIVATE: u32 = 2;
const PROFILE_PUBLIC: u32 = 4;
const PROTOCOL_UDP: u32 = 17;
const PROTOCOL_ANY: u32 = 256;

/// One inbound rule for this program that could carry the phone's UDP traffic.
struct ProgramRule<'a> {
    listed: &'a ListedRule,
    /// `AllowKind::ReplaceBlock`'s delete is sure to take it (`judge`).
    replaceable: bool,
}

/// `judge`'s answer, and the enabled block rules on the private network behind a
/// `Blocked` (what `after_allow` remembers if Allow leaves them in place).
#[derive(Debug)]
pub struct Judged {
    pub state: RuleState,
    winning_blocks: Vec<ListedRule>,
}

impl Judged {
    /// A read that failed: `Unknown`, no rules.
    pub fn unknown(reason: String) -> Self {
        Judged { state: RuleState::Unknown(reason), winning_blocks: Vec::new() }
    }
}

/// Judges `listing` for `exe`. `env` expands `%NAME%` in a rule's program path (rules may
/// store `%ProgramFiles%\...`); `canon` says where a path really is when the file exists
/// (`canonical`), so an 8.3 short name or a junction in either path still matches.
/// `unreplaceable` is the block rules an Allow already failed to replace (`UNREPLACEABLE`).
///
/// A rule counts when its program is `exe` (case-insensitive, after expansion), its
/// protocol is UDP or Any, and nothing else narrows it (`ListedRule::unrestricted`): any
/// local and remote address, any local and remote port, every adapter and interface type,
/// and no Windows service. That goes for allow and block alike (review r7, M3):
/// - An allow limited to one remote address, a local address, a remote port (a phone's
///   source port is random) or an adapter may not carry the phone, so it isn't coverage:
///   the row reads `Missing` and Allow adds the D13 rule, which does. The cost of being
///   wrong is one UAC prompt and a second rule; the other way round the row would say
///   "Phones connect directly" while they all went through the relay.
/// - A block limited the same way blocks only some traffic, and Windows applies it only
///   to that: a block for one remote address doesn't stop a phone on another. Judged as
///   winning, it would read `Blocked` and Allow would delete a rule someone narrowed on
///   purpose, or read `BlockedByRule` on a network where phones connect directly. So it
///   is skipped too. The local-port case is the same: the port can change (D7's port-0
///   fallback), and a service rule never matches this process.
///
/// A winning block rule reads `Blocked` (Allow replaces it) only when Allow's delete
/// (`program="<exe>" protocol=UDP`) is sure to take it: protocol UDP, and its program
/// written as `exe` once quotes, case, slashes and a `\\?\` prefix are set aside, with no
/// `%VARIABLE%` and no other spelling of the path, and not one Allow already left in place.
/// Any other block reads `BlockedByRule`: no Allow, which might leave the rule in place
/// behind a UAC prompt (review r6, M1).
///
/// Known gaps, each rare and each leaving the row calm:
/// - A narrowed block rule that does cover the phone (one for `LocalSubnet`, or for the
///   desktop's LAN adapter) is skipped, so the row can read `Allowed` while it blocks.
///   Someone made that rule by hand, for this program.
/// - An allow rule with no program ("UDP 7414, any program") isn't listed, so the row reads
///   `Missing` and offers Allow, which only adds a rule.
/// - A policy's own allow rule for this program still applies where local rules are
///   ignored, but isn't told apart from a local one: that network reads `inboundBlocked`.
pub(crate) fn judge(
    listing: &Listing,
    exe: &Path,
    env: impl Fn(&str) -> Option<String>,
    canon: impl Fn(&str) -> Option<String>,
    unreplaceable: &BTreeSet<ListedRule>,
) -> Judged {
    let expected = normalize_path(&exe.to_string_lossy(), &env);
    let expected_real = canon(&expected);
    let is_this_program = |program: &str| {
        let path = normalize_path(program, &env);
        if path == expected || Some(&path) == expected_real.as_ref() {
            return true;
        }
        // Resolving a path touches the disk, so only for a rule that could be an alias of
        // this program: the same file name (a junction), or a `~` (an 8.3 short name).
        let file_name = |p: &str| p.rsplit('\\').next().unwrap_or("").to_owned();
        if file_name(&path) != file_name(&expected) && !path.contains('~') && !expected.contains('~') {
            return false;
        }
        canon(&path).is_some_and(|real| real == expected || Some(&real) == expected_real.as_ref())
    };
    let literal = |path: &str| normalize_path(path, &|_| None);
    let exe_literal = literal(&exe.to_string_lossy());
    let rules: Vec<ProgramRule> = listing
        .rules
        .iter()
        .filter(|r| {
            (r.protocol == PROTOCOL_UDP || r.protocol == PROTOCOL_ANY)
                && r.unrestricted()
                && r.service.trim().is_empty()
                && is_this_program(&r.program)
        })
        .map(|r| ProgramRule {
            listed: r,
            replaceable: r.protocol == PROTOCOL_UDP
                && literal(&r.program) == exe_literal
                && !unreplaceable.contains(r),
        })
        .collect();
    let state = evaluate(listing, &rules);
    let winning_blocks = match state {
        RuleState::Blocked => rules
            .iter()
            .map(|r| r.listed)
            .filter(|r| !r.allow && r.enabled && r.profiles & PROFILE_PRIVATE != 0)
            .cloned()
            .collect(),
        _ => Vec::new(),
    };
    Judged { state, winning_blocks }
}

/// How one network type treats this program's inbound UDP.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Cover {
    Covered,
    /// Block-all, or local rules ignored: no rule of ours can help.
    InboundBlocked,
    /// A block rule for this program applies; Windows lets it win over any allow.
    /// `replaceable` when Allow's delete takes every one that applies.
    Blocked { replaceable: bool },
    Disabled,
    Missing,
}

fn cover(p: u32, switches: ProfileSwitches, rules: &[ProgramRule]) -> Cover {
    let applies = |r: &&ProgramRule| r.listed.profiles & p != 0;
    let any = |allow: bool, enabled: bool| {
        rules.iter().filter(applies).any(|r| r.listed.allow == allow && r.listed.enabled == enabled)
    };
    if !switches.firewall_enabled {
        Cover::Covered
    } else if switches.block_all_inbound {
        Cover::InboundBlocked
    } else if switches.local_rules_ignored {
        if switches.default_inbound_allow {
            Cover::Covered
        } else {
            Cover::InboundBlocked
        }
    } else if any(false, true) {
        let replaceable =
            rules.iter().filter(applies).filter(|r| !r.listed.allow && r.listed.enabled).all(|r| r.replaceable);
        Cover::Blocked { replaceable }
    } else if switches.default_inbound_allow || any(true, true) {
        Cover::Covered
    } else if any(true, false) {
        Cover::Disabled
    } else {
        Cover::Missing
    }
}

/// The row's answer from each current network type's `cover`. Private is judged first,
/// because that is the network D13's rule is for.
fn evaluate(listing: &Listing, rules: &[ProgramRule]) -> RuleState {
    let cover = |p: u32, switches: ProfileSwitches| cover(p, switches, rules);
    // With no network at all, the row answers the rule's own question: is it there for
    // private networks?
    let active = if listing.active == 0 { PROFILE_PRIVATE } else { listing.active };
    let networks = active & (PROFILE_PRIVATE | PROFILE_PUBLIC);
    if networks == 0 {
        // Only a domain network (review r5, M1). Never judged as Private: a private-only
        // rule doesn't apply there, and Allow can't help, so no Allow and no question.
        return if active & PROFILE_DOMAIN != 0 && cover(PROFILE_DOMAIN, listing.domain) == Cover::Covered {
            RuleState::Allowed
        } else {
            RuleState::OtherNetwork
        };
    }
    if networks & PROFILE_PRIVATE != 0 {
        match cover(PROFILE_PRIVATE, listing.private) {
            Cover::Covered => {}
            Cover::InboundBlocked => return RuleState::InboundBlocked,
            Cover::Blocked { replaceable: true } => return RuleState::Blocked,
            Cover::Blocked { replaceable: false } => return RuleState::BlockedByRule,
            Cover::Disabled => return RuleState::Disabled,
            Cover::Missing => return RuleState::Missing,
        }
    }
    if networks & PROFILE_PUBLIC != 0 && cover(PROFILE_PUBLIC, listing.public) != Cover::Covered {
        return RuleState::PublicNetwork;
    }
    RuleState::Allowed
}

fn normalize_path(path: &str, env: &impl Fn(&str) -> Option<String>) -> String {
    let path = expand_env(path.trim().trim_matches('"'), env).replace('/', "\\");
    let path = match path.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned(),
    };
    path.to_lowercase()
}

/// `%NAME%` becomes its value. An unknown name stays as written, as with Windows' own
/// `ExpandEnvironmentStrings`.
fn expand_env(path: &str, env: &impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = path;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('%') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let name = &after[..end];
        match env(name).filter(|_| !name.is_empty()) {
            Some(value) => out.push_str(&value),
            None => out.push_str(&rest[start..start + end + 2]),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real listing from the Stage B device run's PC (2026-10-19): Ethernet and Tailscale
    /// Private, Wi-Fi Public (`profiles 6`). The rules were printed by the PowerShell read
    /// this replaced, which asked the same COM object for the same fields, trimmed to the
    /// Tesseract rules and a few others; the `TesseractTest` rules are the ones Windows' own
    /// prompt made (`tmp/stageB/device-run/a-firewall-rules.txt`). The `switches` lines are
    /// the same PC's, read through `INetFwPolicy2` (review r5); the `mergePolicy` lines its
    /// registry (review r6: no Group Policy for the firewall, so none is set). Each rule's
    /// remaining conditions were read through `read_listing` on the same PC (review r7, M3),
    /// and two of its `LocalSubnet` rules added.
    ///
    /// One line each, tab-separated:
    /// `profiles <active bits>`
    /// `switches <profile> <firewall on 1/0> <block all inbound 1/0> <default inbound 1 allow / 0 block>`
    /// `mergePolicy <profile> <Group Policy's AllowLocalPolicyMerge, or - when unset>`
    /// `rule <enabled 1/0> <action 1 allow / 0 block> <protocol> <profile bits> <local ports> <service> <program> <name>`
    /// then, optionally (review r7, M3; left off, they read as Windows' prompt writes them):
    /// `<remote addresses *> <local addresses *> <remote ports *> <adapter count 0> <interface types All>`
    const REAL: &str = include_str!("fixtures/firewall-listing-real.txt");
    const TEST_EXE: &str = r"D:\cargo-target-v032test\release\desktop.exe";
    /// Windows' prompt with only "Private" ticked: allow on Private, block on Public.
    const DEBUG_EXE: &str =
        r"C:\programming\self\01monorepos\tesseract\apps\desktop\src-tauri\target\debug\desktop.exe";
    const INSTALLED_EXE: &str = r"C:\Program Files\Tesseract\desktop.exe";

    /// Windows' own defaults for a network type: firewall on, nothing let in unasked.
    const DEFAULTS: ProfileSwitches =
        ProfileSwitches {
            firewall_enabled: true,
            block_all_inbound: false,
            default_inbound_allow: false,
            local_rules_ignored: false,
        };

    /// Reads the fixture format above. A missing `switches` line means Windows' defaults.
    fn listing(text: &str) -> Listing {
        let mut l = Listing {
            active: 0,
            domain: DEFAULTS,
            private: DEFAULTS,
            public: DEFAULTS,
            rules: Vec::new(),
            listed: 0,
        };
        let bit = |s: &str| s.trim() == "1";
        for line in text.lines() {
            let line = line.trim_end_matches('\r');
            let f: Vec<&str> = line.split('\t').collect();
            match f[0] {
                "" => {}
                "profiles" => l.active = f[1].parse().unwrap(),
                "switches" => {
                    let s = profile(&mut l, f[1]);
                    s.firewall_enabled = bit(f[2]);
                    s.block_all_inbound = bit(f[3]);
                    s.default_inbound_allow = bit(f[4]);
                }
                "mergePolicy" => {
                    let value = (f[2] != "-").then(|| f[2].parse().unwrap());
                    profile(&mut l, f[1]).local_rules_ignored = ignores_local_rules(value);
                }
                "rule" => l.rules.push(ListedRule {
                    enabled: bit(f[1]),
                    allow: bit(f[2]),
                    protocol: f[3].parse().unwrap(),
                    profiles: f[4].parse().unwrap(),
                    local_ports: f[5].to_owned(),
                    service: f[6].to_owned(),
                    program: f[7].to_owned(),
                    name: f[8].to_owned(),
                    remote_addresses: f.get(9).unwrap_or(&"*").to_string(),
                    local_addresses: f.get(10).unwrap_or(&"*").to_string(),
                    remote_ports: f.get(11).unwrap_or(&"*").to_string(),
                    interfaces: f.get(12).map_or(0, |n| n.parse().unwrap()),
                    interface_types: f.get(13).unwrap_or(&"All").to_string(),
                }),
                other => panic!("unknown fixture line {other:?}"),
            }
        }
        l
    }

    fn profile<'a>(l: &'a mut Listing, bit: &str) -> &'a mut ProfileSwitches {
        match bit {
            "1" => &mut l.domain,
            "2" => &mut l.private,
            "4" => &mut l.public,
            other => panic!("profile {other}"),
        }
    }

    fn state(text: &str, exe: &str) -> RuleState {
        judge_fresh(&listing(text), Path::new(exe), |_| None, |_| None)
    }

    /// `judge` before any Allow has failed.
    fn judge_fresh(
        listing: &Listing,
        exe: &Path,
        env: impl Fn(&str) -> Option<String>,
        canon: impl Fn(&str) -> Option<String>,
    ) -> RuleState {
        judge(listing, exe, env, canon, &BTreeSet::new()).state
    }

    /// The listing with the current network types replaced.
    fn on(bits: u32, listing: &str) -> String {
        let rest = listing.split_once('\n').map(|(_, rest)| rest).unwrap_or("");
        format!("profiles\t{bits}\n{rest}")
    }

    /// One rule line for the installed program.
    fn rule(enabled: u8, action: u8, protocol: u32, profiles: u32, ports: &str, name: &str) -> String {
        format!("rule\t{enabled}\t{action}\t{protocol}\t{profiles}\t{ports}\t\t{INSTALLED_EXE}\t{name}\n")
    }

    /// Stage B finding 2: Windows' prompt rule, named `TesseractTest`, let every sync run
    /// direct while the row (which looked only for our rule's name) said Blocked.
    #[test]
    fn v0_32_firewall_windows_prompt_rule_under_another_name_is_allowed() {
        assert_eq!(state(REAL, TEST_EXE), RuleState::Allowed);
        // Case and slashes don't matter; the path must be this program's.
        assert_eq!(state(REAL, &TEST_EXE.to_uppercase().replace('\\', "/")), RuleState::Allowed);
        assert_eq!(state(REAL, r"D:\cargo-target-v032test\release\other.exe"), RuleState::Missing);
    }

    #[test]
    fn v0_32_firewall_rule_for_another_program_does_not_count() {
        // The installed app has no rule in the listing; the dev and test builds' don't help it.
        assert_eq!(state(REAL, INSTALLED_EXE), RuleState::Missing);
        assert_eq!(state(&on(4, REAL), INSTALLED_EXE), RuleState::PublicNetwork);
    }

    #[test]
    fn v0_32_firewall_block_on_public_leaves_private_allowed() {
        // Private allowed, Public blocked: over the PC's Wi-Fi (Public) phones can't get in.
        assert_eq!(state(REAL, DEBUG_EXE), RuleState::PublicNetwork);
        assert_eq!(state(&on(2, REAL), DEBUG_EXE), RuleState::Allowed);
    }

    #[test]
    fn v0_32_firewall_our_named_rule_is_private_only() {
        let ours = rule(1, 1, PROTOCOL_UDP, 2, "*", RULE_NAME);
        assert_eq!(state(&format!("profiles\t2\n{ours}"), INSTALLED_EXE), RuleState::Allowed);
        // Ethernet Private and Wi-Fi Public, as on the device-run PC: the rule covers one.
        assert_eq!(state(&format!("profiles\t6\n{ours}"), INSTALLED_EXE), RuleState::PublicNetwork);
        assert_eq!(state(&format!("profiles\t4\n{ours}"), INSTALLED_EXE), RuleState::PublicNetwork);
        // With no network at all, the rule's own question stands.
        assert_eq!(state(&format!("profiles\t0\n{ours}"), INSTALLED_EXE), RuleState::Allowed);
        assert_eq!(state("profiles\t0\n", INSTALLED_EXE), RuleState::Missing);
    }

    /// Review r5 (M1): a work laptop on its domain network only. Judged as Private, it was
    /// asked the question, and after Allow the row said "connect directly" while Windows
    /// still dropped the traffic on the Domain profile.
    #[test]
    fn v0_32_firewall_domain_only_network_is_never_judged_as_private() {
        assert_eq!(state("profiles\t1\n", INSTALLED_EXE), RuleState::OtherNetwork);
        let private_only = rule(1, 1, PROTOCOL_UDP, 2, "*", RULE_NAME);
        assert_eq!(state(&format!("profiles\t1\n{private_only}"), INSTALLED_EXE), RuleState::OtherNetwork);
        // A rule that does cover Domain (Windows' prompt can make one for all profiles),
        // or the Domain firewall off, really does let phones in.
        let everywhere = rule(1, 1, PROTOCOL_UDP, 2147483647, "*", "Tesseract");
        assert_eq!(state(&format!("profiles\t1\n{everywhere}"), INSTALLED_EXE), RuleState::Allowed);
        assert_eq!(state("profiles\t1\nswitches\t1\t0\t0\t0\n", INSTALLED_EXE), RuleState::Allowed);
        // Domain beside Private: Private is judged, as before.
        assert_eq!(state(&format!("profiles\t3\n{private_only}"), INSTALLED_EXE), RuleState::Allowed);
        assert_eq!(state("profiles\t3\n", INSTALLED_EXE), RuleState::Missing);
    }

    #[test]
    fn v0_32_firewall_disabled_rule() {
        let off = rule(0, 1, PROTOCOL_UDP, 2, "*", RULE_NAME);
        assert_eq!(state(&format!("profiles\t2\n{off}"), INSTALLED_EXE), RuleState::Disabled);
        // A disabled rule beside an enabled one changes nothing.
        let on_too = rule(1, 1, PROTOCOL_UDP, 2, "*", "Tesseract");
        assert_eq!(state(&format!("profiles\t2\n{off}{on_too}"), INSTALLED_EXE), RuleState::Allowed);
    }

    #[test]
    fn v0_32_firewall_block_rule_wins_over_allow() {
        let allow = rule(1, 1, PROTOCOL_UDP, 6, "*", RULE_NAME);
        // What dismissing Windows' own pop-up leaves: one block per protocol.
        let block = rule(1, 0, PROTOCOL_UDP, 2147483647, "*", "Tesseract");
        assert_eq!(state(&format!("profiles\t2\n{allow}{block}"), INSTALLED_EXE), RuleState::Blocked);
        assert_eq!(
            state(&format!("profiles\t4\n{allow}{block}"), INSTALLED_EXE),
            RuleState::PublicNetwork
        );
        // A disabled block blocks nothing.
        let block_off = rule(0, 0, PROTOCOL_ANY, 2147483647, "", "Tesseract");
        assert_eq!(state(&format!("profiles\t2\n{allow}{block_off}"), INSTALLED_EXE), RuleState::Allowed);
    }

    /// Review r6 (M1): Allow's delete is `program="<exe>" protocol=UDP`, so a block it might
    /// not take reads `BlockedByRule` (no Allow) instead of offering a UAC prompt per click
    /// that changes nothing.
    #[test]
    fn v0_32_firewall_block_allow_cannot_delete_gets_no_allow() {
        let allow = rule(1, 1, PROTOCOL_UDP, 6, "*", RULE_NAME);
        let on_private = |rules: &str| state(&format!("profiles\t2\n{allow}{rules}"), INSTALLED_EXE);
        // The New Inbound Rule wizard's "Program → Block": protocol Any.
        let any = rule(1, 0, PROTOCOL_ANY, 2147483647, "", "Block Tesseract");
        assert_eq!(on_private(&any), RuleState::BlockedByRule);
        // The program stored with a variable (or any other spelling of the path).
        let env = "rule\t1\t0\t17\t2\t*\t\t%ProgramFiles%\\Tesseract\\desktop.exe\tTesseract\n";
        let program_files = |name: &str| (name == "ProgramFiles").then(|| r"C:\Program Files".to_owned());
        let judged = judge_fresh(&listing(&format!("profiles\t2\n{env}")), Path::new(INSTALLED_EXE), program_files, |_| None);
        assert_eq!(judged, RuleState::BlockedByRule);
        let short = "rule\t1\t0\t17\t2\t*\t\tC:\\PROGRA~1\\Tesseract\\desktop.exe\tTesseract\n";
        let canon = |p: &str| (p == r"c:\progra~1\tesseract\desktop.exe").then(|| INSTALLED_EXE.to_lowercase());
        let judged = judge_fresh(&listing(&format!("profiles\t2\n{short}")), Path::new(INSTALLED_EXE), |_| None, canon);
        assert_eq!(judged, RuleState::BlockedByRule);
        // One the delete can't take beside one it can: still no Allow.
        let udp = rule(1, 0, PROTOCOL_UDP, 2, "*", "Tesseract");
        assert_eq!(on_private(&format!("{udp}{any}")), RuleState::BlockedByRule);
        // Plain UDP, the exact path: quotes, case, slashes and `\\?\` don't matter.
        assert_eq!(on_private(&udp), RuleState::Blocked);
        let spelled = "rule\t1\t0\t17\t2\t*\t\t\"\\\\?\\C:/PROGRAM FILES/Tesseract/DESKTOP.EXE\"\tTesseract\n";
        assert_eq!(on_private(spelled), RuleState::Blocked);
        // An Any block on Public only leaves Private's replaceable one deciding.
        let any_public = rule(1, 0, PROTOCOL_ANY, 4, "", "Block Tesseract");
        assert_eq!(on_private(&format!("{udp}{any_public}")), RuleState::Blocked);
    }

    /// Review r6 (M1, belt and braces): a block still there after `ReplaceBlock` ran means
    /// its delete can't reach it, so the answer is `BlockedByRule`, not Allow again.
    #[test]
    fn v0_32_firewall_block_that_survives_allow_is_blocked_by_rule() {
        let replaced = Elevation::Ran(AllowKind::ReplaceBlock);
        let read = |state: RuleState| Judged { state, winning_blocks: Vec::new() };
        let after = |ran: Elevation, state: RuleState| remember_unreplaced(ran, read(state), &mut BTreeSet::new());
        assert_eq!(after(replaced, RuleState::Blocked), RuleState::BlockedByRule);
        assert_eq!(after(replaced, RuleState::Allowed), RuleState::Allowed);
        assert_eq!(after(replaced, RuleState::PublicNetwork), RuleState::PublicNetwork);
        // Our own rule's Allow, or nothing run (UAC declined): the state as read.
        assert_eq!(after(Elevation::Ran(AllowKind::OurRule), RuleState::Blocked), RuleState::Blocked);
        assert_eq!(after(Elevation::NothingRan, RuleState::Blocked), RuleState::Blocked);
        assert_eq!(after(Elevation::NothingRan, RuleState::Missing), RuleState::Missing);
    }

    /// Review r7 (M1): r6's `BlockedByRule` lasted only for Allow's own answer. The Settings
    /// row reads again straight after (and on every visit), `judge` called the same rule
    /// replaceable again, and Allow was back: one UAC prompt per click. Now the rule Allow
    /// left in place is remembered, every later read says `BlockedByRule`, and once the rule
    /// is gone (or changed) Allow is offered again.
    #[test]
    fn v0_32_firewall_block_allow_left_in_place_stays_blocked_by_rule() {
        let allow = rule(1, 1, PROTOCOL_UDP, 6, "*", RULE_NAME);
        let block = rule(1, 0, PROTOCOL_UDP, 2, "*", "Policy block");
        let other_block = rule(1, 0, PROTOCOL_UDP, 2, "*", "Another block");
        let blocked = listing(&format!("profiles\t2\n{allow}{block}"));
        let exe = Path::new(INSTALLED_EXE);
        let mut remembered = BTreeSet::new();
        let read = |l: &Listing, remembered: &BTreeSet<ListedRule>| judge(l, exe, |_| None, |_| None, remembered);

        // Before any Allow: replaceable, so Allow is offered.
        let before = read(&blocked, &remembered);
        assert_eq!(before.state, RuleState::Blocked);
        assert_eq!(before.winning_blocks, vec![blocked.rules[1].clone()]);
        // `ReplaceBlock` ran and the block is still there.
        let after = remember_unreplaced(Elevation::Ran(AllowKind::ReplaceBlock), read(&blocked, &remembered), &mut remembered);
        assert_eq!(after, RuleState::BlockedByRule);
        // Every later read says the same, not `Blocked` (no Allow, no prompt).
        forget_gone(&mut remembered, &blocked);
        assert_eq!(read(&blocked, &remembered).state, RuleState::BlockedByRule);
        assert_eq!(read(&blocked, &remembered).state, RuleState::BlockedByRule);
        // A second, new block beside it: the remembered one still decides.
        let both = listing(&format!("profiles\t2\n{allow}{block}{other_block}"));
        forget_gone(&mut remembered, &both);
        assert_eq!(read(&both, &remembered).state, RuleState::BlockedByRule);
        // The rule is gone: forgotten, and a new block for this program is replaceable again.
        let replaced = listing(&format!("profiles\t2\n{allow}{other_block}"));
        forget_gone(&mut remembered, &replaced);
        assert!(remembered.is_empty());
        assert_eq!(read(&replaced, &remembered).state, RuleState::Blocked);
        assert_eq!(read(&blocked, &remembered).state, RuleState::Blocked, "it came back: try Allow once more");
        // Allow that worked remembers nothing.
        let fixed = listing(&format!("profiles\t2\n{allow}"));
        let after = remember_unreplaced(Elevation::Ran(AllowKind::ReplaceBlock), read(&fixed, &remembered), &mut remembered);
        assert_eq!(after, RuleState::Allowed);
        assert!(remembered.is_empty());
    }

    /// Review r5 (M3): each network type's own switches. A firewall that is off, or that
    /// lets everything in, needs no rule (no needless question); "block all incoming" or a
    /// policy that ignores local rules beats any rule (no false green, and no Allow).
    #[test]
    fn v0_32_firewall_profile_switches_decide_before_rules() {
        let private_rule = rule(1, 1, PROTOCOL_UDP, 2, "*", RULE_NAME);
        let block = rule(1, 0, PROTOCOL_UDP, 2, "*", "Tesseract");
        let with = |extra: &str, rules: &str| state(&format!("profiles\t2\n{extra}{rules}"), INSTALLED_EXE);
        // Firewall off for Private: everything gets in, past block rules too.
        assert_eq!(with("switches\t2\t0\t0\t0\n", ""), RuleState::Allowed);
        assert_eq!(with("switches\t2\t0\t0\t0\n", &block), RuleState::Allowed);
        // Default inbound Allow: in, unless a block rule says otherwise.
        assert_eq!(with("switches\t2\t1\t0\t1\n", ""), RuleState::Allowed);
        assert_eq!(with("switches\t2\t1\t0\t1\n", &block), RuleState::Blocked);
        // Block all incoming: no rule helps, ours included.
        assert_eq!(with("switches\t2\t1\t1\t0\n", &private_rule), RuleState::InboundBlocked);
        assert_eq!(with("switches\t2\t1\t1\t1\n", ""), RuleState::InboundBlocked);
        // A policy ignores rules made on this PC.
        assert_eq!(with("mergePolicy\t2\t0\n", &private_rule), RuleState::InboundBlocked);
        assert_eq!(with("mergePolicy\t2\t0\n", &block), RuleState::InboundBlocked);
        assert_eq!(with("mergePolicy\t2\t0\nswitches\t2\t1\t0\t1\n", ""), RuleState::Allowed);
        // The Public side of a Private + Public PC.
        let both = |extra: &str| state(&format!("profiles\t6\n{extra}{private_rule}"), INSTALLED_EXE);
        assert_eq!(both(""), RuleState::PublicNetwork);
        assert_eq!(both("switches\t4\t0\t0\t0\n"), RuleState::Allowed);
        assert_eq!(both("switches\t4\t1\t0\t1\n"), RuleState::Allowed);
        assert_eq!(both("switches\t4\t1\t1\t0\n"), RuleState::PublicNetwork);
        // The real PC's switches are Windows' defaults: its rules decide.
        let real = listing(REAL);
        assert_eq!((real.domain, real.private, real.public), (DEFAULTS, DEFAULTS, DEFAULTS));
    }

    /// Review r6 (L1): only Group Policy's `AllowLocalPolicyMerge = 0` makes a network type
    /// ignore rules made on this PC, and only that type. A policy that merely sets the
    /// firewall (the value unset, or 1) leaves Allow on offer.
    #[test]
    fn v0_32_firewall_local_rules_ignored_only_where_policy_says_so() {
        assert!(ignores_local_rules(Some(0)));
        assert!(!ignores_local_rules(None));
        assert!(!ignores_local_rules(Some(1)));
        let private_rule = rule(1, 1, PROTOCOL_UDP, 2, "*", RULE_NAME);
        let with = |bits: u32, extra: &str| state(&format!("profiles\t{bits}\n{extra}{private_rule}"), INSTALLED_EXE);
        assert_eq!(with(2, "mergePolicy\t2\t1\n"), RuleState::Allowed);
        assert_eq!(with(2, "mergePolicy\t2\t-\n"), RuleState::Allowed);
        assert_eq!(with(2, "mergePolicy\t2\t0\n"), RuleState::InboundBlocked);
        // Per network type: Public's policy doesn't touch Private, and the reverse.
        assert_eq!(with(2, "mergePolicy\t4\t0\nmergePolicy\t1\t0\n"), RuleState::Allowed);
        assert_eq!(with(6, "mergePolicy\t4\t0\n"), RuleState::PublicNetwork);
        assert_eq!(with(6, "mergePolicy\t2\t0\n"), RuleState::InboundBlocked);
        // Without a policy, nothing on Missing changes: Allow still helps.
        assert_eq!(state("profiles\t2\nmergePolicy\t2\t1\n", INSTALLED_EXE), RuleState::Missing);
    }

    #[test]
    fn v0_32_firewall_protocol_any_counts_and_tcp_does_not() {
        // Protocol Any (256) has no ports, like the EA app's rule in the real listing.
        let any = rule(1, 1, PROTOCOL_ANY, 2147483647, "", "Tesseract");
        assert_eq!(state(&format!("profiles\t6\n{any}"), INSTALLED_EXE), RuleState::Allowed);
        let tcp = rule(1, 1, 6, 2147483647, "*", "Tesseract");
        assert_eq!(state(&format!("profiles\t2\n{tcp}"), INSTALLED_EXE), RuleState::Missing);
    }

    #[test]
    fn v0_32_firewall_port_and_service_limited_rules_do_not_count() {
        let port = rule(1, 1, PROTOCOL_UDP, 2, "7415", "Tesseract");
        assert_eq!(state(&format!("profiles\t2\n{port}"), INSTALLED_EXE), RuleState::Missing);
        let service = format!("rule\t1\t1\t17\t2\t*\tsharedaccess\t{INSTALLED_EXE}\tTesseract\n");
        assert_eq!(state(&format!("profiles\t2\n{service}"), INSTALLED_EXE), RuleState::Missing);
    }

    /// One enabled UDP rule on Private for the installed program, with its other conditions
    /// (remote addresses, local addresses, remote ports, adapter count, interface types).
    fn narrowed(action: u8, conditions: [&str; 5]) -> String {
        let [remote, local, remote_ports, adapters, types] = conditions;
        format!("rule\t1\t{action}\t17\t2\t*\t\t{INSTALLED_EXE}\tTesseract\t{remote}\t{local}\t{remote_ports}\t{adapters}\t{types}\n")
    }

    /// Review r7 (M3): an allow narrowed to some addresses, ports or adapters may not carry
    /// the phone, so it isn't coverage: `Missing`, and Allow adds the D13 rule.
    #[test]
    fn v0_32_firewall_narrowed_allow_is_not_coverage() {
        let on_private = |rules: &str| state(&format!("profiles\t2\n{rules}"), INSTALLED_EXE);
        let open = ["*", "*", "*", "0", "All"];
        assert_eq!(on_private(&narrowed(1, open)), RuleState::Allowed);
        // Empty strings mean "any" too, and the type list's case doesn't matter.
        assert_eq!(on_private(&narrowed(1, ["", "", "", "0", "all"])), RuleState::Allowed);
        for (what, conditions) in [
            ("remote 127.0.0.1", ["127.0.0.1/255.255.255.255", "*", "*", "0", "All"]),
            ("another local address", ["*", "192.168.50.7/255.255.255.255", "*", "0", "All"]),
            ("remote port 53", ["*", "*", "53", "0", "All"]),
            ("one adapter", ["*", "*", "*", "1", "All"]),
            ("remote access only", ["*", "*", "*", "0", "RemoteAccess"]),
        ] {
            assert_eq!(on_private(&narrowed(1, conditions)), RuleState::Missing, "{what}");
            // Beside an open allow, the open one still covers.
            assert_eq!(on_private(&format!("{}{}", narrowed(1, conditions), narrowed(1, open))), RuleState::Allowed, "{what}");
        }
        // A narrowed allow is not "Disabled" either when it is off.
        let off = narrowed(1, ["127.0.0.1", "*", "*", "0", "All"]).replacen("rule\t1", "rule\t0", 1);
        assert_eq!(on_private(&off), RuleState::Missing);
    }

    /// Review r7 (M3): Windows applies a narrowed block only to the traffic it names, so
    /// one for another remote address doesn't stop the phone. Skipped, not `Blocked`: Allow
    /// would delete a rule someone narrowed on purpose.
    #[test]
    fn v0_32_firewall_narrowed_block_does_not_win() {
        let allow = narrowed(1, ["*", "*", "*", "0", "All"]);
        let on_private = |rules: &str| state(&format!("profiles\t2\n{allow}{rules}"), INSTALLED_EXE);
        assert_eq!(on_private(&narrowed(0, ["*", "*", "*", "0", "All"])), RuleState::Blocked);
        for conditions in [
            ["203.0.113.9", "*", "*", "0", "All"],
            ["*", "10.0.0.5", "*", "0", "All"],
            ["*", "*", "53", "0", "All"],
            ["*", "*", "*", "2", "All"],
            ["*", "*", "*", "0", "Wireless"],
        ] {
            assert_eq!(on_private(&narrowed(0, conditions)), RuleState::Allowed, "{conditions:?}");
        }
    }

    /// The real PC's conditions, as the COM read gives them: Windows' prompt rules are `*`
    /// for addresses and ports (empty remote ports for protocol Any), no adapters and `All`
    /// types, so they count; PowerToys' `LocalSubnet` rule doesn't.
    #[test]
    fn v0_32_firewall_real_listing_keeps_its_conditions() {
        let real = listing(REAL);
        let test = real.rules.iter().find(|r| r.program == TEST_EXE && r.protocol == PROTOCOL_UDP).unwrap();
        assert!(test.unrestricted(), "{test:?}");
        let ea = real.rules.iter().find(|r| r.name == "EA app (EADesktop)").unwrap();
        assert_eq!((ea.protocol, ea.remote_ports.as_str()), (PROTOCOL_ANY, ""));
        assert!(ea.unrestricted(), "{ea:?}");
        let powertoys = r"C:\Program Files\PowerToys\PowerToys.MouseWithoutBorders.exe";
        assert_eq!(state(REAL, powertoys), RuleState::Missing, "an allow for LocalSubnet only");
        assert_eq!(state(REAL, r"C:\Program Files\Electronic Arts\EA Desktop\EA Desktop\EADesktop.exe"), RuleState::Allowed);
    }

    #[test]
    fn v0_32_firewall_program_paths_expand_and_normalize() {
        let text = "profiles\t2\nrule\t1\t1\t17\t2\t*\t\t\"%ProgramFiles%/TESSERACT/desktop.exe\"\tTesseract\n";
        let env = |name: &str| (name == "ProgramFiles").then(|| r"C:\Program Files".to_owned());
        assert_eq!(judge_fresh(&listing(text), Path::new(INSTALLED_EXE), env, |_| None), RuleState::Allowed);
        assert_eq!(state(text, INSTALLED_EXE), RuleState::Missing, "an unknown variable stays as written");
        assert_eq!(
            judge_fresh(&listing(&on(2, REAL)), Path::new(&format!(r"\\?\{TEST_EXE}")), |_| None, |_| None),
            RuleState::Allowed
        );
        assert_eq!(normalize_path(r"\\?\UNC\nas\apps\desktop.exe", &|_| None), r"\\nas\apps\desktop.exe");
        assert_eq!(expand_env(r"100%\a", &|_| None), r"100%\a");
        assert_eq!(expand_env("%A%%B%x", &|n| Some(n.to_lowercase())), "abx");
    }

    /// Review r5 (L6): an 8.3 short name or a junction in either path is the same program
    /// once both are resolved. The disk is asked only about a rule that could be an alias.
    #[test]
    fn v0_32_firewall_short_names_and_junctions_match_their_real_path() {
        let asked = std::cell::RefCell::new(Vec::<String>::new());
        let canon = |p: &str| {
            asked.borrow_mut().push(p.to_owned());
            match p {
                r"c:\progra~1\tesseract\desktop.exe" => Some(r"c:\program files\tesseract\desktop.exe".to_owned()),
                r"d:\link\desktop.exe" | r"d:\real\desktop.exe" => Some(r"d:\real\desktop.exe".to_owned()),
                _ => None,
            }
        };
        let one = |program: &str| format!("profiles\t2\nrule\t1\t1\t17\t2\t*\t\t{program}\tTesseract\n");
        let judged = |program: &str, exe: &str| judge_fresh(&listing(&one(program)), Path::new(exe), |_| None, canon);
        assert_eq!(judged(r"C:\PROGRA~1\Tesseract\desktop.exe", INSTALLED_EXE), RuleState::Allowed);
        assert_eq!(judged(r"D:\real\desktop.exe", r"D:\link\desktop.exe"), RuleState::Allowed);
        assert_eq!(judged(r"D:\link\desktop.exe", r"D:\real\desktop.exe"), RuleState::Allowed);
        assert_eq!(judged(r"D:\elsewhere\desktop.exe", r"D:\link\desktop.exe"), RuleState::Missing);
        asked.borrow_mut().clear();
        assert_eq!(judged(r"C:\Python\python.exe", INSTALLED_EXE), RuleState::Missing);
        assert_eq!(*asked.borrow(), vec![INSTALLED_EXE.to_lowercase()], "only the exe itself was resolved");
    }

    #[test]
    fn v0_32_firewall_new_states_serialize_in_camel_case() {
        assert_eq!(serde_json::to_string(&RuleState::OtherNetwork).unwrap(), r#""otherNetwork""#);
        assert_eq!(serde_json::to_string(&RuleState::InboundBlocked).unwrap(), r#""inboundBlocked""#);
        assert_eq!(serde_json::to_string(&RuleState::Blocked).unwrap(), r#""blocked""#);
        assert_eq!(serde_json::to_string(&RuleState::BlockedByRule).unwrap(), r#""blockedByRule""#);
    }

    const SYSTEM: &str = r"C:\Windows\System32";

    /// `cmd` sees the joining `&` outside quotes, and any `&` in the path inside them.
    fn check_one_separator(args: &str, path_part: &str) {
        let inner = args.strip_prefix("/d /v:off /s /c \"").unwrap().strip_suffix('"').unwrap();
        let outside: Vec<usize> = inner
            .char_indices()
            .scan(false, |quoted, (i, c)| {
                if c == '"' {
                    *quoted = !*quoted;
                }
                Some((c == '&' && !*quoted).then_some(i))
            })
            .flatten()
            .collect();
        assert_eq!(outside.len(), 1, "exactly one command separator: {inner}");
        assert_eq!(inner.matches(path_part).count(), 2, "both halves name this program");
        assert!(inner[..outside[0]].contains("delete rule"), "the delete runs first");
        assert!(inner[outside[0]..].contains("add rule"));
        assert_eq!(inner.matches('"').count() % 2, 0, "balanced quotes");
    }

    /// Stage B review round 2 (MINOR 2): one elevated `cmd` runs the delete, then the add,
    /// joined by an unconditional `&`, with the program path quoted for `cmd` (spaces and
    /// parentheses inside the quotes). Built only, never run.
    #[test]
    fn v0_32_firewall_allow_deletes_then_adds_in_one_command() {
        let exe = Path::new(r"C:\Program Files (x86)\Tesseract & Co\desktop.exe");
        let (program, args) = allow_command(Path::new(SYSTEM), exe, AllowKind::OurRule).unwrap();
        assert_eq!(program, Path::new(r"C:\Windows\System32\cmd.exe"));
        assert_eq!(
            args,
            concat!(
                r#"/d /v:off /s /c ""#,
                r#""C:\Windows\System32\netsh.exe" advfirewall firewall delete rule "#,
                r#"name="Tesseract direct phone connections" dir=in "#,
                r#"program="C:\Program Files (x86)\Tesseract & Co\desktop.exe" protocol=UDP"#,
                " & ",
                r#""C:\Windows\System32\netsh.exe" advfirewall firewall add rule "#,
                r#"name="Tesseract direct phone connections" dir=in action=allow "#,
                r#"program="C:\Program Files (x86)\Tesseract & Co\desktop.exe" "#,
                r#"enable=yes protocol=UDP profile=private""#,
            )
        );
        check_one_separator(&args, "Tesseract & Co");
    }

    /// Decided 2026-10-19 (user, after review r5): in `Blocked`, Allow deletes every inbound
    /// UDP rule for this program (`name=all`, block ones included; `netsh` can't pick by
    /// action), then adds ours. Every other state keeps the name-scoped delete.
    #[test]
    fn v0_32_firewall_allow_replaces_a_block_rule() {
        let exe = Path::new(r"C:\Program Files (x86)\Tesseract & Co\desktop.exe");
        let (program, args) = allow_command(Path::new(SYSTEM), exe, AllowKind::ReplaceBlock).unwrap();
        assert_eq!(program, Path::new(r"C:\Windows\System32\cmd.exe"));
        assert_eq!(
            args,
            concat!(
                r#"/d /v:off /s /c ""#,
                r#""C:\Windows\System32\netsh.exe" advfirewall firewall delete rule "#,
                r#"name=all dir=in "#,
                r#"program="C:\Program Files (x86)\Tesseract & Co\desktop.exe" protocol=UDP"#,
                " & ",
                r#""C:\Windows\System32\netsh.exe" advfirewall firewall add rule "#,
                r#"name="Tesseract direct phone connections" dir=in action=allow "#,
                r#"program="C:\Program Files (x86)\Tesseract & Co\desktop.exe" "#,
                r#"enable=yes protocol=UDP profile=private""#,
            )
        );
        check_one_separator(&args, "Tesseract & Co");
        assert_eq!(AllowKind::for_state(&RuleState::Blocked), AllowKind::ReplaceBlock);
        for other in [
            RuleState::Missing,
            RuleState::Disabled,
            RuleState::Allowed,
            RuleState::PublicNetwork,
            RuleState::InboundBlocked,
            RuleState::OtherNetwork,
            RuleState::BlockedByRule,
            RuleState::Unknown("x".into()),
        ] {
            assert_eq!(AllowKind::for_state(&other), AllowKind::OurRule, "{other:?}");
        }
    }

    /// `%` can't be made literal inside `cmd`'s quotes, so such a path is refused, not
    /// passed on for `cmd` to expand. `!` is literal with `/v:off`.
    #[test]
    fn v0_32_firewall_allow_refuses_a_path_cmd_would_expand() {
        for kind in [AllowKind::OurRule, AllowKind::ReplaceBlock] {
            let refused = allow_command(Path::new(SYSTEM), Path::new(r"C:\Users\100%\desktop.exe"), kind);
            assert!(refused.unwrap_err().contains("by hand"));
            let (_, args) = allow_command(Path::new(SYSTEM), Path::new(r"C:\Users\Wow!\desktop.exe"), kind).unwrap();
            assert!(args.contains(r#"program="C:\Users\Wow!\desktop.exe""#));
        }
    }

    /// Review r5 (L2): No at the UAC prompt means nothing ran, and the caller reads the
    /// state again (no error toast, Allow still offered); any other failure stays an error.
    #[test]
    fn v0_32_firewall_declining_uac_is_not_an_error() {
        assert_eq!(after_failed_elevation(UAC_DECLINED, "cancelled"), Ok(Elevation::NothingRan));
        assert_eq!(after_failed_elevation(1223, "cancelled"), Ok(Elevation::NothingRan));
        let denied = after_failed_elevation(0x8007_0005_u32 as i32, "Access is denied.");
        assert_eq!(denied, Err("elevate the firewall command: Access is denied.".into()));
    }

    /// Review r6 (nit 1): the two codes are Windows' own "the user cancelled", as
    /// `ShellExecuteExW` reports it, not literals checked against themselves.
    #[cfg(windows)]
    #[test]
    fn v0_32_firewall_uac_declined_is_windows_cancelled() {
        use windows::Win32::Foundation::ERROR_CANCELLED;
        assert_eq!(UAC_DECLINED, windows::core::HRESULT::from_win32(ERROR_CANCELLED.0).0);
        assert_eq!(1223, ERROR_CANCELLED.0 as i32);
    }

    /// Review r6 (nit 3): a `\\` path is never resolved, so a rule for a program on a dead
    /// network share can't stall the read. `\\.\C:\...` exists, so only the guard says None.
    #[cfg(windows)]
    #[test]
    fn v0_32_firewall_network_paths_are_not_resolved() {
        let cmd = system_dir().unwrap().join("cmd.exe");
        let cmd = cmd.to_string_lossy();
        assert!(canonical(&cmd).is_some());
        assert_eq!(canonical(&format!(r"\\.\{cmd}")), None);
        assert_eq!(canonical(r"\\nas\apps\desktop.exe"), None);
    }

    /// Review r7 (M2): the folder comes only from the Windows call, read the way
    /// `GetSystemDirectoryW` answers: the length, or the size it needs, or 0.
    #[test]
    fn v0_32_firewall_system_dir_comes_from_the_windows_call() {
        let answer = |dir: &'static str| {
            move |buffer: &mut [u16]| {
                let wide: Vec<u16> = dir.encode_utf16().collect();
                if buffer.len() <= wide.len() {
                    return wide.len() as u32 + 1;
                }
                buffer[..wide.len()].copy_from_slice(&wide);
                wide.len() as u32
            }
        };
        assert!(system_dir_from(|_| 0).is_err(), "the call failed: refuse, don't guess");
        let long = Box::leak(format!(r"C:\{}\System32", "x".repeat(300)).into_boxed_str());
        let relative = system_dir_from(answer(r"Windows\System32"));
        if cfg!(windows) {
            assert_eq!(system_dir_from(answer(SYSTEM)), Ok(PathBuf::from(SYSTEM)));
            assert_eq!(system_dir_from(answer(long)), Ok(PathBuf::from(&*long)), "a buffer too small grows");
            assert!(relative.unwrap_err().contains("full path"));
        }
        assert!(system_dir_from(|buffer: &mut [u16]| buffer.len() as u32 + 1).is_err(), "never settles");
    }

    /// Review r7 (M2): a `SystemRoot` pointing somewhere else doesn't move what Allow
    /// elevates. Changing the variable inside this process would race the other tests (and
    /// Windows' own DLLs read it), so a copy of this test binary runs the probe below with
    /// it set to a fake folder and reports the `cmd.exe` Allow would elevate.
    #[cfg(windows)]
    #[test]
    fn v0_32_firewall_elevated_target_ignores_system_root() {
        let fake = std::env::temp_dir().join("tesseract-fake-windows");
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "server::firewall::tests::v0_32_firewall_elevated_target_probe"])
            .args(["--ignored", "--nocapture", "--test-threads=1"])
            .env("SystemRoot", &fake)
            .env("TESSERACT_FIREWALL_PROBE", "1")
            .output()
            .expect("run the probe");
        let printed = String::from_utf8_lossy(&output.stdout);
        let target = printed
            .lines()
            // The harness prints the test's name on the same line, before it.
            .find_map(|l| l.split_once("ELEVATES=").map(|(_, target)| target))
            .unwrap_or_else(|| panic!("the probe printed no target: {printed}"));
        let args = printed.lines().find_map(|l| l.strip_prefix("ARGS=")).expect("the probe's parameters");
        let exe = std::env::current_exe().unwrap();
        let (expected, expected_args) = allow_command(&system_dir().unwrap(), &exe, AllowKind::OurRule).unwrap();
        assert_eq!(Path::new(target), expected);
        assert_eq!(args, expected_args, "netsh.exe comes from the same folder");
        assert!(!Path::new(target).starts_with(&fake), "{target}");
    }

    /// Only for the test above, which runs it in a child process with `SystemRoot` changed.
    #[cfg(windows)]
    #[test]
    #[ignore = "run by v0_32_firewall_elevated_target_ignores_system_root"]
    fn v0_32_firewall_elevated_target_probe() {
        if std::env::var("TESSERACT_FIREWALL_PROBE").as_deref() != Ok("1") {
            return;
        }
        let exe = std::env::current_exe().unwrap();
        let (program, args) = allow_command(&system_dir().unwrap(), &exe, AllowKind::OurRule).unwrap();
        println!("ELEVATES={}", program.display());
        println!("ARGS={args}");
    }

    /// Review r6 (L3): the COM read itself, against this machine's real firewall (CI runs
    /// it on windows-latest). Read-only and needs no admin rights. Checks numbers and paths
    /// only, never rule names, which Windows translates.
    #[cfg(windows)]
    #[test]
    fn v0_32_firewall_live_listing_reads_real_rules() {
        let listing = read_listing().expect("read the firewall through INetFwPolicy2");
        assert!(listing.active <= 7, "profile bits {}", listing.active);
        assert!(listing.listed > 64, "only {} rules listed: the batch loop stopped early", listing.listed);
        assert!(!listing.rules.is_empty());
        // Most program rules carry no other condition (review r7, M3); none reading so
        // would mean the conditions are misread, and every allow would read `missing`.
        assert!(listing.rules.iter().any(ListedRule::unrestricted), "no rule reads as unrestricted");
        // Core Networking - DHCP-In, one of Windows' own allow rules: svchost, UDP, local
        // port 68, the dhcp service. Strict on CI's runner image. A PC where a clean-up tool
        // removed Windows' built-in rules has none (the 2026-10-19 dev PC: 277 rules, none of
        // them built in), so there the check only reports.
        let dhcp = listing.rules.iter().find(|r| {
            r.program.to_lowercase().ends_with(r"\svchost.exe")
                && r.protocol == PROTOCOL_UDP
                && r.local_ports == "68"
                && r.service.eq_ignore_ascii_case("dhcp")
        });
        if std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true") {
            let dhcp = dhcp.unwrap_or_else(|| panic!("no DHCP-In rule among {} inbound rules", listing.rules.len()));
            assert!(dhcp.allow, "DHCP-In is an allow rule");
        } else if dhcp.is_none() {
            eprintln!("no DHCP-In rule here (Windows' built-in rules removed?); CI checks it");
        }
    }

    /// The uninstaller removes exactly what Allow adds: its hook elevates `netsh.exe` with
    /// Allow's delete half. Read from `installer-hooks.nsh`, with NSIS's `$\"` and
    /// `$SYSDIR` / `$INSTDIR` resolved the way the installer would. D13 amended 2026-10-19:
    /// the installer adds no rule (no admin prompt at install), so there is no install hook
    /// and no `add rule` anywhere in the hooks.
    #[test]
    fn v0_32_firewall_allow_delete_matches_the_uninstaller() {
        let nsh = include_str!("../../installer-hooks.nsh");
        assert!(nsh.contains(&format!("!define TESSERACT_FIREWALL_RULE \"{RULE_NAME}\"")));
        assert!(!nsh.contains("!macro NSIS_HOOK_POSTINSTALL"), "the installer must not add the rule");
        assert!(!nsh.contains("add rule"), "the installer must not add the rule");
        let exe = Path::new(r"C:\Program Files (x86)\Tesseract & Co\desktop.exe");
        let resolve = |s: &str| {
            s.replace("$\\\"", "\"")
                .replace("${TESSERACT_FIREWALL_RULE}", RULE_NAME)
                .replace("$SYSDIR", SYSTEM)
                .replace("$INSTDIR\\desktop.exe", &exe.to_string_lossy())
        };
        // The `StrCpy $0` / `StrCpy $1` pair the hook passes to TESSERACT_FIREWALL_EXEC.
        let body = nsh
            .split("!macro NSIS_HOOK_POSTUNINSTALL")
            .nth(1)
            .and_then(|rest| rest.split("!macroend").next())
            .expect("NSIS_HOOK_POSTUNINSTALL in installer-hooks.nsh");
        assert_eq!(body.matches("!insertmacro TESSERACT_FIREWALL_EXEC").count(), 1);
        let value = |reg: &str| {
            let line = body
                .lines()
                .map(str::trim)
                .find_map(|l| l.strip_prefix(&format!("StrCpy {reg} ")))
                .unwrap_or_else(|| panic!("NSIS_HOOK_POSTUNINSTALL's StrCpy {reg}"));
            resolve(&line[1..line.len() - 1])
        };
        let (_, args) = allow_command(Path::new(SYSTEM), exe, AllowKind::OurRule).unwrap();
        assert_eq!(Path::new(&value("$0")), Path::new(SYSTEM).join("netsh.exe"));
        let delete = args
            .split(r#"netsh.exe" "#)
            .nth(1)
            .and_then(|rest| rest.split(r#" & ""#).next())
            .unwrap();
        assert_eq!(value("$1"), delete);
    }
}
