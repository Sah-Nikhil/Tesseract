//! v0.32 D13: the inbound UDP rule for direct phone connections.

use std::path::{Path, PathBuf};

use serde::Serialize;

pub const RULE_NAME: &str = "Tesseract direct phone connections";

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RuleState {
    Allowed,
    Disabled,
    Missing,
    #[cfg_attr(windows, allow(dead_code))] // Constructed only by the non-Windows branch.
    NotApplicable,
    Unknown(String),
}

#[cfg(windows)]
pub fn rule_state() -> RuleState {
    use std::os::windows::process::CommandExt;
    let exe = match std::env::current_exe() {
        Ok(path) => path,
        Err(e) => return RuleState::Unknown(format!("find desktop executable: {e}")),
    };
    let netsh = match system_dir() {
        Ok(dir) => dir.join("netsh.exe"),
        Err(e) => return RuleState::Unknown(e),
    };
    let mut cmd = std::process::Command::new(netsh);
    cmd.args([
        "advfirewall",
        "firewall",
        "show",
        "rule",
        &format!("name={RULE_NAME}"),
        "verbose",
    ]);
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    match cmd.output() {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let state = parse_rule_state(&stdout, &exe);
            if output.status.success() || state == RuleState::Missing {
                state
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr);
                RuleState::Unknown(
                    format!("netsh failed: {} {}", stdout.trim(), stderr.trim())
                        .trim()
                        .to_owned(),
                )
            }
        }
        Err(e) => RuleState::Unknown(format!("run netsh: {e}")),
    }
}

#[cfg(not(windows))]
pub fn rule_state() -> RuleState {
    RuleState::NotApplicable
}

/// Windows' own `System32`, from `%SystemRoot%`, so neither `netsh` nor `cmd` is looked up
/// on `PATH`. Refuses rather than guesses when it is unset.
#[cfg_attr(not(windows), allow(dead_code))]
fn system_dir() -> Result<PathBuf, String> {
    match std::env::var_os("SystemRoot").map(PathBuf::from) {
        Some(root) if root.is_absolute() => Ok(root.join("System32")),
        _ => Err("SystemRoot is not set, so Windows' netsh can't be found".into()),
    }
}

/// D13's **Allow**: one elevated `cmd.exe` (one UAC prompt) that deletes our rule for `exe`
/// and then adds the installer's rule for it. Returns the program to elevate and its
/// parameters; never runs anything, so a test can check the exact command.
///
/// Delete-then-add makes Allow idempotent without reading the rule first. The read can't
/// always be trusted: on a localized Windows `parse_rule_state` answers `Unknown` even when
/// the right rule exists, the button stays offered, and a plain `add` (Stage B review,
/// round 2) put one more duplicate rule in on every click. The delete takes every rule
/// with our name, direction, program and protocol, duplicates included, and is the
/// uninstaller's own delete. It is scoped to this program on purpose: a test desktop's
/// Allow must not remove the installed app's rule, which has the same name. The two are
/// joined with `&`, which runs the add whether or not the delete found anything ("No rules
/// match" fails the delete), and `cmd` exits with the add's code.
///
/// Quoting is `cmd`'s, not the C runtime's: `/s /c "..."` strips only the outer pair of
/// quotes and runs the rest as typed, and inside quotes `&`, `(`, `)` and spaces in a path
/// are plain text. `/d` skips any AutoRun command and `/v:off` keeps `!` literal. `%` can't
/// be made literal inside quotes, so a program path holding one is refused rather than
/// risk `cmd` expanding part of it. The add's arguments match `installer-hooks.nsh` (a
/// test compares them).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn allow_command(system_dir: &Path, exe: &Path) -> Result<(PathBuf, String), String> {
    let exe = exe.to_string_lossy();
    if exe.contains('%') || exe.contains('"') {
        return Err(format!(
            "Tesseract runs from a folder whose path can't be passed to the firewall command \
             safely ({exe}). Add an inbound UDP rule for that program on private networks by hand."
        ));
    }
    let netsh = system_dir.join("netsh.exe");
    let netsh = netsh.display();
    let delete = format!(
        r#""{netsh}" advfirewall firewall delete rule name="{RULE_NAME}" dir=in program="{exe}" protocol=UDP"#
    );
    let add = format!(
        r#""{netsh}" advfirewall firewall add rule name="{RULE_NAME}" dir=in action=allow program="{exe}" enable=yes protocol=UDP profile=private"#
    );
    Ok((system_dir.join("cmd.exe"), format!(r#"/d /v:off /s /c "{delete} & {add}""#)))
}

/// Windows asks for elevation once, waits for the delete-then-add (`allow_command`), and
/// reads the rule back.
#[cfg(windows)]
pub fn allow_elevated() -> Result<RuleState, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};

    let exe = std::env::current_exe().map_err(|e| format!("find desktop executable: {e}"))?;
    // A program-scoped rule also covers the port-0 fallback. The parameters go to `cmd` as
    // one ShellExecute parameter string.
    let (program, args) = allow_command(&system_dir()?, &exe)?;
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
        ShellExecuteExW(&mut info).map_err(|e| format!("elevate the firewall command: {e}"))?;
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
    Ok(rule_state())
}

#[cfg(not(windows))]
pub fn allow_elevated() -> Result<RuleState, String> {
    Ok(RuleState::NotApplicable)
}

/// Parse English `netsh ... show rule ... verbose` fields in any order. Windows
/// localizes these labels, so unknown output returns `Unknown` rather than a
/// misleading `Missing`. A future localized parser can extend the field aliases.
pub fn parse_rule_state(netsh_output: &str, exe: &Path) -> RuleState {
    if netsh_output
        .to_ascii_lowercase()
        .contains("no rules match the specified criteria")
    {
        return RuleState::Missing;
    }
    let expected_path = normalize_path(&exe.to_string_lossy());
    let mut saw_rule = false;
    let mut disabled = false;
    let mut unknown = false;
    let mut fields = std::collections::HashMap::<String, String>::new();
    for line in netsh_output.lines().chain(std::iter::once("")) {
        if line.trim().is_empty() {
            if !fields.is_empty() {
                if fields.contains_key("rule name") {
                    saw_rule = true;
                } else {
                    unknown = true;
                }
                if fields
                    .get("rule name")
                    .is_some_and(|name| name == RULE_NAME)
                {
                    let keys = [
                        "program",
                        "direction",
                        "protocol",
                        "action",
                        "profiles",
                        "enabled",
                    ];
                    if keys.iter().any(|key| !fields.contains_key(*key)) {
                        unknown = true;
                    } else if fields
                        .get("program")
                        .is_some_and(|path| normalize_path(path) == expected_path)
                        && fields
                            .get("direction")
                            .is_some_and(|v| v.eq_ignore_ascii_case("in"))
                        && fields
                            .get("protocol")
                            .is_some_and(|v| v.eq_ignore_ascii_case("udp"))
                        && fields
                            .get("action")
                            .is_some_and(|v| v.eq_ignore_ascii_case("allow"))
                        && fields.get("profiles").is_some_and(|v| {
                            v.split(',')
                                .any(|p| p.trim().eq_ignore_ascii_case("private"))
                        })
                    {
                        match fields.get("enabled").map(|v| v.to_ascii_lowercase()) {
                            Some(v) if v == "yes" => return RuleState::Allowed,
                            Some(v) if v == "no" => disabled = true,
                            _ => unknown = true,
                        }
                    }
                }
            }
            fields.clear();
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim().to_owned();
        fields.insert(key, value);
    }
    if disabled {
        RuleState::Disabled
    } else if unknown {
        RuleState::Unknown("unrecognized firewall rule fields or enabled state".into())
    } else if saw_rule {
        RuleState::Missing
    } else {
        RuleState::Unknown("unrecognized or localized netsh output".into())
    }
}

fn normalize_path(path: &str) -> String {
    path.trim()
        .trim_matches('"')
        .replace('/', "\\")
        .to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exe() -> &'static Path {
        Path::new(r"C:\Program Files\Tesseract\desktop.exe")
    }

    #[test]
    fn v0_32_firewall_real_netsh_fixture_shape() {
        let raw = include_str!("fixtures/netsh-real-windbg.txt");
        assert!(raw.contains("Rule Name:                            WinDbg"));
        assert!(raw.contains("Protocol:                             UDP"));
        assert!(
            raw.contains("Program:                              C:\\Program Files\\WindowsApps")
        );
        assert_eq!(parse_rule_state(raw, exe()), RuleState::Missing);
    }

    #[test]
    fn v0_32_firewall_allowed_disabled_missing_fixtures() {
        assert_eq!(
            parse_rule_state(include_str!("fixtures/netsh-allowed.txt"), exe()),
            RuleState::Allowed
        );
        assert_eq!(
            parse_rule_state(include_str!("fixtures/netsh-disabled.txt"), exe()),
            RuleState::Disabled
        );
        assert_eq!(
            parse_rule_state(include_str!("fixtures/netsh-missing.txt"), exe()),
            RuleState::Missing
        );
    }

    #[test]
    fn v0_32_firewall_checks_program_and_fields() {
        let allowed = include_str!("fixtures/netsh-allowed.txt");
        assert_eq!(
            parse_rule_state(allowed, Path::new(r"C:\other\desktop.exe")),
            RuleState::Missing
        );
        assert_eq!(
            parse_rule_state(
                &allowed.replace(
                    "Direction:                            In",
                    "Direction:                            Out"
                ),
                exe()
            ),
            RuleState::Missing
        );
        assert_eq!(
            parse_rule_state(
                &allowed.replace(
                    "Profiles:                             Domain,Private,Public",
                    "Profiles:                             Public"
                ),
                exe()
            ),
            RuleState::Missing
        );
        assert!(matches!(
            parse_rule_state("unknown localized response", exe()),
            RuleState::Unknown(_)
        ));
        assert!(matches!(
            parse_rule_state(
                &allowed.replace(
                    "Protocol:                             UDP",
                    "Protocole:                            UDP"
                ),
                exe()
            ),
            RuleState::Unknown(_)
        ));
        let lines = allowed.lines().collect::<Vec<_>>();
        let reordered = lines[1..]
            .iter()
            .chain(std::iter::once(&lines[0]))
            .copied()
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(parse_rule_state(&reordered, exe()), RuleState::Allowed);
    }

    const SYSTEM: &str = r"C:\Windows\System32";

    /// Stage B review round 2 (MINOR 2): one elevated `cmd` runs the delete, then the add,
    /// joined by an unconditional `&`, with the program path quoted for `cmd` (spaces and
    /// parentheses inside the quotes). Built only, never run.
    #[test]
    fn v0_32_firewall_allow_deletes_then_adds_in_one_command() {
        let exe = Path::new(r"C:\Program Files (x86)\Tesseract & Co\desktop.exe");
        let (program, args) = allow_command(Path::new(SYSTEM), exe).unwrap();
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
        // `cmd` sees the joining `&` outside quotes, and the one in the path inside them.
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
        assert_eq!(inner.matches("Tesseract & Co").count(), 2, "both halves name this program");
        assert!(inner[..outside[0]].contains("delete rule"), "the delete runs first");
        assert!(inner[outside[0]..].contains("add rule"));
        assert_eq!(inner.matches('"').count() % 2, 0, "balanced quotes");
    }

    /// `%` can't be made literal inside `cmd`'s quotes, so such a path is refused, not
    /// passed on for `cmd` to expand. `!` is literal with `/v:off`.
    #[test]
    fn v0_32_firewall_allow_refuses_a_path_cmd_would_expand() {
        let refused = allow_command(Path::new(SYSTEM), Path::new(r"C:\Users\100%\desktop.exe"));
        assert!(refused.unwrap_err().contains("by hand"));
        let (_, args) = allow_command(Path::new(SYSTEM), Path::new(r"C:\Users\Wow!\desktop.exe")).unwrap();
        assert!(args.contains(r#"program="C:\Users\Wow!\desktop.exe""#));
    }

    /// The installer runs the Settings button's command exactly: its install hook elevates
    /// `cmd.exe` with `allow_command`'s parameters, and its uninstall hook elevates
    /// `netsh.exe` with the same scoped delete. Read from `installer-hooks.nsh`, with
    /// NSIS's `$\"` and `$SYSDIR` / `$INSTDIR` resolved the way the installer would.
    #[test]
    fn v0_32_firewall_allow_matches_the_installers_commands() {
        let nsh = include_str!("../../installer-hooks.nsh");
        assert!(nsh.contains(&format!("!define TESSERACT_FIREWALL_RULE \"{RULE_NAME}\"")));
        let exe = Path::new(r"C:\Program Files (x86)\Tesseract & Co\desktop.exe");
        let resolve = |s: &str| {
            s.replace("$\\\"", "\"")
                .replace("${TESSERACT_FIREWALL_RULE}", RULE_NAME)
                .replace("$SYSDIR", SYSTEM)
                .replace("$INSTDIR\\desktop.exe", &exe.to_string_lossy())
        };
        // The `StrCpy $0` / `StrCpy $1` pair each hook passes to TESSERACT_FIREWALL_EXEC.
        let hook = |name: &str| {
            let body = nsh
                .split(&format!("!macro {name}"))
                .nth(1)
                .and_then(|rest| rest.split("!macroend").next())
                .unwrap_or_else(|| panic!("{name} in installer-hooks.nsh"));
            assert_eq!(body.matches("!insertmacro TESSERACT_FIREWALL_EXEC").count(), 1, "{name}");
            let value = |reg: &str| {
                let line = body
                    .lines()
                    .map(str::trim)
                    .find_map(|l| l.strip_prefix(&format!("StrCpy {reg} ")))
                    .unwrap_or_else(|| panic!("{name}'s StrCpy {reg}"));
                resolve(&line[1..line.len() - 1])
            };
            (value("$0"), value("$1"))
        };
        let (program, args) = allow_command(Path::new(SYSTEM), exe).unwrap();
        let (install_program, install_args) = hook("NSIS_HOOK_POSTINSTALL");
        assert_eq!(Path::new(&install_program), program);
        assert_eq!(install_args, args);

        let (uninstall_program, uninstall_args) = hook("NSIS_HOOK_POSTUNINSTALL");
        assert_eq!(Path::new(&uninstall_program), Path::new(SYSTEM).join("netsh.exe"));
        let delete = args
            .split(r#"netsh.exe" "#)
            .nth(1)
            .and_then(|rest| rest.split(r#" & ""#).next())
            .unwrap();
        assert_eq!(uninstall_args, delete);
    }
}
