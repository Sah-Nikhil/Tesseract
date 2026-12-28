#!/bin/bash
#
# Remove Tesseract from this Mac. It lists what it finds, then asks about each group; the answer is
# No unless you type y. It removes only what it can tell is Tesseract's. Notes are never part of
# another group: each Vault is asked about on its own, and only the word DELETE removes it.
#
#   bash scripts/uninstall-macos.sh --dry-run    show everything it would do, remove nothing
#   bash scripts/uninstall-macos.sh              ask, then remove
#   bash scripts/uninstall-macos.sh --tools      also ask about Rust, bun and the Homebrew packages
#
# Rust, bun and Homebrew may have been here before Tesseract, and this script can't tell, so it asks
# about them only with --tools. SSH keys, Xcode and ~/TesseractReel are never removed.
#
# Runs on the bash 3.2 that macOS ships. No eval, no sudo. It never quits or kills a program.
#
# For tests: HOME is honoured. With a HOME that isn't this user's real one, nothing outside that
# HOME is looked at (no /Applications, Homebrew or launchctl) unless one of these names it:
#   TESSERACT_UNINSTALL_APPS       folder that holds Tesseract.app
#   TESSERACT_UNINSTALL_CHECKOUT   the repository
#   TESSERACT_UNINSTALL_BREW       the brew program
#   TESSERACT_UNINSTALL_LAUNCHCTL  the launchctl program

set -u
export LC_ALL=en_US.UTF-8

DRY=0
TOOLS=0
CUR=""            # scratch for functions that return a path
FAILED=0
REMOVED=0
IDS="com.v3sper.tesseract com.v3sper.tesseract.test"
BREW_PACKAGES="cmake cocoapods ffmpeg gh node"

# Every model file the app downloads, by name (slots.rs and packages/shared/ai-setup;
# scripts/lib/uninstall-macos.test.ts compares them). In a folder the user chose, only these go.
AI_SLOTS="text generative captioning image audio hindi-speech"
MODEL_FILES="embeddinggemma-300M-Q8_0.gguf Qwen3-8B-Q4_K_M.gguf
SmolVLM2-2.2B-Instruct-Q4_K_M.gguf mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf
moondream2-text-model-f16_ct-vicuna.gguf moondream2-mmproj-f16-20250414.gguf
vision_model_fp16.onnx ggml-large-v3-turbo-q5_0.bin sravaani-1.5-Q8_0.gguf"

VAULTS=()         # folders holding tesseract.db
AI_DIRS=()        # model folders chosen in Settings, outside the default place
UNREADABLE=()     # app-data folders whose config.json doesn't say where the Vault is

say()  { printf '%s\n' "$*"; }
head_() { printf '\n== %s ==\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }

stop_at_eof() {
  printf '\n'
  say "No more input, so this stops here. Nothing further was removed."
  finish
  exit 1
}

# ask "question": 0 for y or yes, 1 for anything else. A dry run answers yes to show the action.
ask() {
  local answer
  if [ "$DRY" = 1 ]; then say "$1 [dry run: showing what yes would do]"; return 0; fi
  printf '%s [y/N] ' "$1"
  IFS= read -r answer || stop_at_eof
  case "$answer" in y|Y|yes|YES|Yes) return 0 ;; esac
  say "  Kept."
  return 1
}

# ask_delete "question": 0 only when the whole answer is DELETE.
ask_delete() {
  local answer
  if [ "$DRY" = 1 ]; then say "$1 [dry run: would need the word DELETE]"; return 0; fi
  printf '%s Type DELETE to remove, or press Return to keep: ' "$1"
  IFS= read -r answer || stop_at_eof
  [ "$answer" = "DELETE" ] && return 0
  say "  Kept."
  return 1
}

size_of() {
  local s
  s=$(/usr/bin/du -sh "$1" 2>/dev/null | /usr/bin/awk 'NR==1 {print $1}')
  printf '%s' "${s:-size unknown}"
}

exists() { [ -e "$1" ] || [ -L "$1" ]; }

# holds OUTER INNER: is INNER the same folder as OUTER, or inside it? Compares the folders
# themselves, so letter case, links and /tmp against /private/tmp don't matter.
holds() {
  local outer="$1" inner="$2" d real
  [ -e "$outer" ] && [ -e "$inner" ] || return 1
  real=$(cd "$inner" 2>/dev/null && pwd -P) || real="$inner"
  for d in "$inner" "$real"; do
    while :; do
      [ "$d" -ef "$outer" ] && return 0
      case "$d" in /|.|"") break ;; esac
      d=$(/usr/bin/dirname "$d")
    done
  done
  return 1
}

# plain_path PATH: absolute, no "..", no line break, and not a folder everything else lives in.
plain_path() {
  local p="$1" d
  case "$p" in
    ""|/|//*|*/) return 1 ;;
    /*) ;;
    *) return 1 ;;
  esac
  case "$p/" in */../*|*/./*|*//*) return 1 ;; esac
  case "$p" in *$'\n'*) return 1 ;; esac
  [ "$p" -ef / ] && return 1
  # HOME, or anything HOME is inside of.
  holds "$p" "$HOME" && return 1
  for d in Library Desktop Documents Downloads Developer Movies Music Pictures Public Applications \
           .ssh .config Library/Caches Library/WebKit Library/Preferences Library/LaunchAgents \
           "Library/Application Support" "Library/Mobile Documents"; do
    [ "$p" -ef "$HOME/$d" ] && return 1
  done
  [ "$p" -ef "$APPS" ] && return 1
  return 0
}

# may_remove PATH [vault]: every rule a path must pass before rm sees it.
may_remove() {
  local p="$1" kind="${2:-}" parent v
  if ! plain_path "$p"; then warn "Refused, not a path this script may remove: '$p'"; return 1; fi
  if holds "$p" "$REEL" || holds "$REEL" "$p"; then warn "Refused, the launch video project is there: $p"; return 1; fi
  parent=$(cd "$(/usr/bin/dirname "$p")" 2>/dev/null && pwd -P) || { warn "Refused, can't read the folder around: $p"; return 1; }
  if [ "$kind" = vault ]; then
    # /Volumes/Stick is a whole disk; /Volumes/Stick/Vault is a folder on it.
    case "$parent" in /|/Users|/Volumes|/System*|/Library*|/usr*|/bin*|/etc*|/private|/private/etc*|/private/var)
      warn "Refused, too close to the top of a disk: $p"; return 1 ;;
    esac
    return 0
  fi
  if [ "$kind" != ai ] && ! holds "$HOME" "$parent" && ! [ "$parent" -ef "$APPS" ]; then
    warn "Refused, outside your home folder: $p"; return 1
  fi
  [ -L "$p" ] && return 0   # only the link goes, nothing behind it
  for v in ${VAULTS[@]+"${VAULTS[@]}"}; do
    if holds "$p" "$v"; then
      warn "Kept: $p"
      warn "A Vault is inside it: $v"
      return 1
    fi
  done
  for v in ${AI_DIRS[@]+"${AI_DIRS[@]}"}; do
    if holds "$p" "$v"; then
      warn "Kept: $p"
      warn "The AI models folder is inside it: $v"
      return 1
    fi
  done
  return 0
}

# take PATH [vault|ai]: remove one path, or say so in a dry run.
take() {
  local p="$1" kind="${2:-}"
  exists "$p" || return 0
  may_remove "$p" "$kind" || return 1
  if [ "$DRY" = 1 ]; then
    say "  would remove $p ($(size_of "$p"))"
    return 0
  fi
  /bin/rm -rf -- "$p"
  if exists "$p"; then
    warn "Could not remove $p"
    FAILED=$((FAILED + 1))
    return 1
  fi
  say "  Removed $p"
  REMOVED=$((REMOVED + 1))
}

# drop_lines FILE LINE...: take whole lines out of a shell start-up file, keeping a copy first.
drop_lines() {
  local file="$1" list tmp copy line
  shift
  [ -f "$file" ] || return 0
  list=$(/usr/bin/mktemp -t tesseract-uninstall) && tmp=$(/usr/bin/mktemp -t tesseract-uninstall) || return 1
  for line in "$@"; do printf '%s\n' "$line"; done > "$list"
  if ! /usr/bin/grep -qxF -f "$list" "$file"; then
    /bin/rm -f -- "$list" "$tmp"
    return 0
  fi
  say "  Lines in $file:"
  /usr/bin/grep -xF -f "$list" "$file" | /usr/bin/sed 's/^/      /'
  if [ "$DRY" = 1 ]; then
    say "  would take those lines out"
  else
    copy="$file.before-tesseract-uninstall"
    # grep answers 1 when no line is left, which is fine here.
    /usr/bin/grep -vxF -f "$list" "$file" > "$tmp"
    # Written into the file, not moved over it, so a link and its permissions survive.
    if /bin/cp -p "$file" "$copy" && /bin/cat "$tmp" > "$file"; then
      say "  Taken out. The file as it was: $copy"
      REMOVED=$((REMOVED + 1))
    else
      warn "Could not change $file"
      FAILED=$((FAILED + 1))
    fi
  fi
  /bin/rm -f -- "$list" "$tmp"
}

add_vault() {
  local p="$1" v
  [ -n "$p" ] || return 0
  for v in ${VAULTS[@]+"${VAULTS[@]}"}; do
    [ "$v" = "$p" ] && return 0
    [ "$v" -ef "$p" ] && return 0
  done
  VAULTS[${#VAULTS[@]}]="$p"
}

# json_text FILE KEY: a text value, or a failure when the file or the key can't be read.
json_text() { /usr/bin/plutil -extract "$2" raw -o - "$1" 2>/dev/null; }

find_everything() {
  local id data p db found
  for id in $IDS; do
    data="$SUPPORT/$id"
    if [ -f "$data/config.json" ]; then
      if p=$(json_text "$data/config.json" vaultPath) && [ -n "$p" ]; then
        if [ -d "$p" ]; then add_vault "$p"; else warn "The Vault named by $data/config.json isn't there now: $p"; fi
      else
        UNREADABLE[${#UNREADABLE[@]}]="$data"
      fi
      if p=$(json_text "$data/config.json" aiDataDir) && [ -n "$p" ] && [ -d "$p" ] && ! [ "$p" -ef "$data" ]; then
        AI_DIRS[${#AI_DIRS[@]}]="$p"
      fi
    fi
    # "<id>.vault" is not a Vault: it holds location.json, the app's note of where the Vault is.
    if [ -f "$data.vault/location.json" ] && p=$(json_text "$data.vault/location.json" vaultPath) && [ -d "$p" ]; then
      add_vault "$p"
    fi
  done
  for p in "$HOME/TesseractTest" "$HOME/TesseractVault"; do
    [ -f "$p/tesseract.db" ] && add_vault "$p"
  done
  # A Vault nobody named, in a folder this script may be asked to remove.
  found=$(/usr/bin/mktemp -t tesseract-uninstall) || exit 1
  for p in "$SUPPORT/com.v3sper.tesseract" "$SUPPORT/com.v3sper.tesseract.vault" \
           "$SUPPORT/com.v3sper.tesseract.test" "$SUPPORT/com.v3sper.tesseract.test.vault" "$CHECKOUT"; do
    if [ -n "$p" ] && [ -d "$p" ]; then /usr/bin/find "$p" -name tesseract.db -type f -print 2>/dev/null; fi
  done > "$found"
  while IFS= read -r db; do add_vault "$(/usr/bin/dirname "$db")"; done < "$found"
  /bin/rm -f -- "$found"
}

show() { if exists "$1"; then printf '  %-8s %s\n' "$(size_of "$1")" "$1"; fi; }

library_paths() {
  local id
  for id in $IDS; do
    say "$HOME/Library/Caches/$id"
    say "$HOME/Library/WebKit/$id"
    say "$HOME/Library/HTTPStorages/$id"
    say "$HOME/Library/HTTPStorages/$id.binarycookies"
    say "$HOME/Library/Cookies/$id.binarycookies"
    say "$HOME/Library/Preferences/$id.plist"
    say "$HOME/Library/Saved Application State/$id.savedState"
    say "$HOME/Library/Logs/$id"
  done
}

build_paths() {
  say "$CHECKOUT/node_modules"
  say "$CHECKOUT/apps/desktop/node_modules"
  say "$CHECKOUT/apps/mobile/node_modules"
  say "$CHECKOUT/packages/shared/node_modules"
  say "$CHECKOUT/apps/desktop/src-tauri/target"
}

# is_our_login_item FILE: the autostart plugin names its file after the app ("Tesseract.plist").
# Another program could use that name, so look at what it starts.
is_our_login_item() {
  [ -f "$1" ] && /usr/bin/grep -qE '/Tesseract(Test)?\.app/Contents/MacOS/desktop</string>' "$1"
}

# is_our_app FOLDER: other programs are called Tesseract too, so ask the app who it is.
is_our_app() {
  local id
  id=$(json_text "$1/Contents/Info.plist" CFBundleIdentifier) || return 1
  case " $IDS " in *" $id "*) return 0 ;; esac
  return 1
}

# ai_files FOLDER: what the app itself put in an AI folder, one path a line. Matching by name,
# because the folder may be one the user already kept models in.
ai_files() {
  local slot name f
  for slot in $AI_SLOTS; do
    for name in $MODEL_FILES; do
      for f in "$1/models/$slot/$name" "$1/models/$slot/$name.part"; do exists "$f" && printf '%s\n' "$f"; done
    done
  done
  for f in "$1"/bin/llama/llama-server "$1"/bin/llama/libllama*.dylib "$1"/bin/llama/libggml*.dylib \
           "$1"/bin/llama/libmtmd*.dylib "$1"/bin/whisper/whisper-server "$1"/bin/whisper/libwhisper*.dylib \
           "$1"/bin/whisper/libggml*.dylib "$1"/bin/.downloads/llama-b*.part "$1"/bin/.downloads/whisper-*.part; do
    exists "$f" && printf '%s\n' "$f"
  done
  return 0
}

# others_in FOLDER: the files in an AI folder's models and bin that aren't in that list.
others_in() {
  local ours f
  ours=$(/usr/bin/mktemp -t tesseract-uninstall) || return 1
  ai_files "$1" > "$ours"
  for f in models bin; do
    [ -d "$1/$f" ] && /usr/bin/find "$1/$f" ! -type d ! -name .DS_Store -print 2>/dev/null
  done | /usr/bin/grep -vxF -f "$ours"
  /bin/rm -f -- "$ours"
  return 0
}

list_everything() {
  local p v any=0 id
  head_ "Found on this Mac"
  is_our_app "$APP" && show "$APP"
  for p in "$HOME/Library/LaunchAgents/Tesseract.plist" "$HOME/Library/LaunchAgents/TesseractTest.plist"; do
    is_our_login_item "$p" && show "$p"
  done
  for v in ${VAULTS[@]+"${VAULTS[@]}"}; do printf '  %-8s %s   <- a Vault, your notes\n' "$(size_of "$v")" "$v"; done
  for v in ${AI_DIRS[@]+"${AI_DIRS[@]}"}; do printf '  %-8s %s   <- the AI models folder\n' "$(size_of "$v")" "$v"; done
  for id in $IDS; do show "$SUPPORT/$id"; show "$SUPPORT/$id.vault"; done
  while IFS= read -r p; do show "$p"; done <<EOF
$(library_paths)
EOF
  [ -n "$CHECKOUT" ] && show "$CHECKOUT"
  [ -n "$CHECKOUT" ] && show "$CHECKOUT/tmp/ios-build"
  if [ "$TOOLS" = 1 ]; then show "$HOME/.rustup"; show "$HOME/.cargo"; show "$HOME/.bun"; fi
  if [ "$TOOLS" = 1 ] && [ -n "$BREW" ]; then
    for p in $BREW_PACKAGES; do
      "$BREW" list --versions "$p" >/dev/null 2>&1 && { printf '  %-8s %s\n' "Homebrew" "$p"; any=1; }
    done
    [ "$any" = 1 ] || say "  Homebrew $BREW"
  fi
  exists "$REEL" && printf '  %-8s %s   <- your launch video project, never removed\n' "$(size_of "$REEL")" "$REEL"
  exists "$XCODE" && printf '  %-8s %s   <- never removed by this script\n' "Xcode" "$XCODE"
  return 0
}

app_is_running() {
  local cmd
  /bin/ps -axo comm= 2>/dev/null | while IFS= read -r cmd; do
    [ "$cmd" = "$APP/Contents/MacOS/desktop" ] && { echo yes; break; }
  done | /usr/bin/grep -q yes
}

in_use() { [ -f "$1/tesseract.db" ] && [ -n "$(/usr/sbin/lsof -t -- "$1/tesseract.db" 2>/dev/null)" ]; }

still_open() {
  local v
  CUR=""
  if app_is_running; then CUR="$APP is running."; return 0; fi
  for v in ${VAULTS[@]+"${VAULTS[@]}"}; do
    if in_use "$v"; then CUR="A running Tesseract (perhaps a test build) has this Vault open: $v"; return 0; fi
  done
  return 1
}

ask_to_quit() {
  local answer
  while still_open; do
    say ""
    say "$CUR"
    if [ "$DRY" = 1 ]; then say "  (dry run: a real run would wait here until you quit it)"; return 0; fi
    say "Please quit it with Command-Q, or its menu bar icon -> Quit Tesseract, so it can save."
    printf 'Press Return once it has quit, or type s to stop here: '
    IFS= read -r answer || stop_at_eof
    case "$answer" in s|S|stop) say "Stopped. Nothing was removed."; exit 0 ;; esac
  done
}

remove_app() {
  exists "$APP" || return 0
  if ! is_our_app "$APP"; then warn "Left alone, it is another program called Tesseract: $APP"; return 0; fi
  head_ "The app"
  show "$APP"
  ask "Remove Tesseract from Applications?" && take "$APP"
}

remove_login_item() {
  local p label
  for p in "$HOME/Library/LaunchAgents/Tesseract.plist" "$HOME/Library/LaunchAgents/TesseractTest.plist"; do
    exists "$p" || continue
    if ! is_our_login_item "$p"; then warn "Left alone, it doesn't start Tesseract: $p"; continue; fi
    head_ "Opening at login"
    show "$p"
    ask "Stop Tesseract opening when you log in?" || continue
    label=$(/usr/bin/basename "$p" .plist)
    if [ "$DRY" = 1 ]; then
      say "  would unload $label from launchd"
    elif [ -n "$LAUNCHCTL" ] && "$LAUNCHCTL" print "gui/$(/usr/bin/id -u)/$label" >/dev/null 2>&1; then
      "$LAUNCHCTL" bootout "gui/$(/usr/bin/id -u)/$label" >/dev/null 2>&1 || warn "launchd would not unload $label; it ends when you log out"
    fi
    take "$p"
  done
}

# The names the app itself writes at the top of a Vault (vault.rs, first run's "{vault}/ai").
strangers_in() {
  local f name
  for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    exists "$f" || continue
    name=$(/usr/bin/basename "$f")
    case "$name" in
      tesseract.db|tesseract.db-wal|tesseract.db-shm|tesseract.db-journal|tesseract.config.json|tesseract.config.tmp|attachments|ai|.DS_Store) ;;
      *) printf '      %s\n' "$name" ;;
    esac
  done
  # The app names every attachment "<id>.<extension>" (commands/attachments.rs).
  /usr/bin/find "$1/attachments" ! -type d ! -name .DS_Store -print 2>/dev/null |
    /usr/bin/grep -vE '/attachments/[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(\.[A-Za-z0-9._-]+)?$' |
    while IFS= read -r f; do printf '      %s\n' "${f#"$1"/}"; done
  if [ -d "$1/ai" ]; then
    { others_in "$1/ai"
      /usr/bin/find "$1/ai" -mindepth 1 -maxdepth 1 ! -name models ! -name bin ! -name .DS_Store -print; } |
      while IFS= read -r f; do printf '      %s\n' "${f#"$1"/}"; done
  fi
}

remove_vaults() {
  local v notes strangers other
  [ "${#VAULTS[@]}" -gt 0 ] || return 0
  head_ "Your notes"
  say "A Vault holds your notes, photos, drawings and voice memos. Removing one can't be undone"
  say "and doesn't go through the Trash. Backups on other drives are not touched."
  for v in "${VAULTS[@]}"; do
    say ""
    say "  Vault:   $v"
    say "  Size:    $(size_of "$v")"
    notes=$(/usr/bin/sqlite3 -readonly "$v/tesseract.db" "SELECT count(*) || ' (' || coalesce(sum(type = 'note'), 0) || ' notes)' FROM objects WHERE deleted_at IS NULL" 2>/dev/null)
    say "  Objects: ${notes:-could not be counted}, not counting its Trash"
    if ! [ -f "$v/tesseract.db" ]; then warn "Left alone: there is no tesseract.db in it."; continue; fi
    if holds "$v" "$HOME" || { [ -n "$CHECKOUT" ] && holds "$v" "$CHECKOUT"; } || holds "$v" "$SUPPORT"; then
      warn "Left alone: other things live inside this folder."; continue
    fi
    other=""
    for CUR in "${VAULTS[@]}"; do
      if [ "$CUR" != "$v" ] && holds "$v" "$CUR"; then other="$CUR"; fi
    done
    if [ -n "$other" ]; then warn "Left alone: another Vault is inside it: $other"; continue; fi
    strangers=$(strangers_in "$v")
    if [ -n "$strangers" ]; then
      warn "Left alone: these aren't Tesseract's. Move them out, or remove the Vault by hand."
      say "$strangers"
      continue
    fi
    ask_delete "  Delete this Vault and everything in it?" || continue
    if [ "$DRY" = 0 ] && in_use "$v"; then warn "Kept: Tesseract has it open again."; continue; fi
    take "$v" vault
  done
}

remove_ai_dirs() {
  local d f slot files others
  for d in ${AI_DIRS[@]+"${AI_DIRS[@]}"}; do
    # Only what the app put there, file by file; the folder was chosen by hand and may hold other models.
    files=$(ai_files "$d")
    [ -n "$files" ] || continue
    head_ "AI models in the folder you chose"
    say "  $d"
    while IFS= read -r f; do show "$f"; done <<EOF
$files
EOF
    others=$(others_in "$d")
    if [ -n "$others" ]; then
      say "  These aren't Tesseract's and stay:"
      printf '%s\n' "$others" | /usr/bin/sed 's/^/      /'
    fi
    ask "Remove the AI models and engines Tesseract put there? They can be downloaded again." || continue
    while IFS= read -r f; do take "$f" ai; done <<EOF
$files
EOF
    [ "$DRY" = 1 ] && continue
    # rmdir removes only an empty folder.
    for slot in $AI_SLOTS; do /bin/rmdir "$d/models/$slot" 2>/dev/null; done
    /bin/rmdir "$d/bin/llama" "$d/bin/whisper" "$d/bin/.downloads" "$d/models" "$d/bin" "$d" 2>/dev/null
  done
  return 0
}

remove_app_data() {
  local id data u what
  for id in $IDS; do
    data="$SUPPORT/$id"
    exists "$data" || exists "$data.vault" || continue
    case "$id" in *.test) what="the test app" ;; *) what="Tesseract" ;; esac
    head_ "Settings and AI models of $what"
    show "$data"; show "$data.vault"
    CUR=""
    for u in ${UNREADABLE[@]+"${UNREADABLE[@]}"}; do [ "$u" = "$data" ] && CUR="$u"; done
    if [ -n "$CUR" ]; then
      warn "Kept: its config.json can't be read, so this script can't tell where the Vault is."
      continue
    fi
    say "  No notes in here. The .vault folder only records where the Vault is."
    ask "Remove the settings, downloaded models and engines of $what?" || continue
    take "$data"
    take "$data.vault"
  done
}

remove_library() {
  local p any=0
  while IFS= read -r p; do exists "$p" && any=1; done <<EOF
$(library_paths)
EOF
  if [ "$any" = 1 ]; then
    head_ "Caches, window state and logs"
    while IFS= read -r p; do show "$p"; done <<EOF
$(library_paths)
EOF
    if ask "Remove these?"; then
      while IFS= read -r p; do take "$p"; done <<EOF
$(library_paths)
EOF
    fi
  fi
  return 0
}

# Without optional locks: git may be in use in the checkout at the same time.
git_() { /usr/bin/git --no-optional-locks -C "$CHECKOUT" "$@"; }

# Work in the checkout that may exist nowhere else. Prints one line per kind, nothing when clean.
unsaved_work() {
  local n
  if ! git_ rev-parse --git-dir >/dev/null 2>&1; then
    say "git can't read it, so this script can't tell whether your work is saved elsewhere"; return
  fi
  n=$(git_ status --porcelain 2>/dev/null | /usr/bin/grep -c .)
  [ "$n" -gt 0 ] && say "$n changed or new files are not committed"
  n=$(git_ log --branches HEAD --not --remotes --oneline 2>/dev/null | /usr/bin/grep -c .)
  [ "$n" -gt 0 ] && say "$n commits are not on the server, as far as this copy knows"
  n=$(git_ stash list 2>/dev/null | /usr/bin/grep -c .)
  [ "$n" -gt 0 ] && say "$n stashes exist only here"
  n=$(git_ worktree list --porcelain 2>/dev/null | /usr/bin/grep -c '^worktree ')
  [ "$n" -gt 1 ] && say "$((n - 1)) other worktrees use this repository and stop working without it"
  for n in "$CHECKOUT"/.env* "$CHECKOUT/scripts/release.secrets.ps1"; do
    [ -f "$n" ] && ! git_ ls-files --error-unmatch "$n" >/dev/null 2>&1 && say "$n is not in git"
  done
  # What git ignores isn't in its count above, and can be somebody's: test notes, a signing key.
  git_ status --porcelain --ignored 2>/dev/null | /usr/bin/sed -n 's/^!! //p' |
    /usr/bin/grep -vE '(^|/)(node_modules|target|dist|build|gen|binaries|test-results|\.expo|\.gradle|\.cxx|\.transcribe-cpp|ios)/|\.tsbuildinfo$|\.DS_Store"?$|THIRD_PARTY_NOTICES|(^|/)\.env' |
    /usr/bin/sed 's/$/ is ignored by git, so it exists only here/'
  return 0
}

# The iPhone app's build files, on their own so they can go while the code stays.
remove_ios_build() {
  local d="$CHECKOUT/tmp/ios-build"
  [ -n "$CHECKOUT" ] && exists "$d" || return 0
  head_ "Build files of the iPhone app"
  show "$d"
  say "  No notes in here. The next iPhone build makes them again, and takes longer once."
  ask "Remove the iPhone build files?" && take "$d"
}

remove_checkout() {
  local work p whole=0
  [ -n "$CHECKOUT" ] && [ -d "$CHECKOUT" ] || return 0
  head_ "The source code"
  show "$CHECKOUT"
  while IFS= read -r p; do [ -d "$p" ] && show "$p"; done <<EOF
$(build_paths)
EOF
  work=$(unsaved_work)
  if [ -n "$work" ]; then
    warn "Not saved anywhere else:"
    printf '%s\n' "$work" | /usr/bin/sed 's/^/      /'
    ask_delete "Remove the whole folder, that work included?" && whole=1
  else
    say "  Everything in it is committed and on the server, as far as this copy knows."
    ask "Remove the whole folder?" && whole=1
  fi
  if [ "$whole" = 1 ]; then
    take "$CHECKOUT" && [ "$DRY" = 0 ] && return 0
    [ "$DRY" = 1 ] && say "  Or, after a No to that:"
  fi
  say "  The lighter choice keeps the code and removes node_modules and target, which a build makes again."
  if ask "Remove only those?"; then
    while IFS= read -r p; do take "$p"; done <<EOF
$(build_paths)
EOF
  fi
  if exists "$CHECKOUT/tmp"; then
    show "$CHECKOUT/tmp"
    say "  Scratch files. Things you put there yourself go with it."
    ask_delete "Remove that folder?" && take "$CHECKOUT/tmp"
  fi
  return 0
}

remove_bun_cache() {
  exists "$HOME/.bun/install/cache" || return 0
  head_ "Downloaded packages"
  show "$HOME/.bun/install/cache"
  say "  bun downloads them again when a project needs them."
  ask "Remove bun's download cache?" && take "$HOME/.bun/install/cache"
}

remove_rust() {
  [ -x "$HOME/.cargo/bin/rustup" ] || return 0
  head_ "Rust"
  show "$HOME/.rustup"; show "$HOME/.cargo"
  warn "Other projects may use it. Everything in ~/.cargo goes, programs from 'cargo install' too."
  ask "Remove Rust, with its own uninstaller?" || return 0
  if [ "$DRY" = 1 ]; then say "  would run: rustup self uninstall"; return 0; fi
  if CARGO_HOME="$HOME/.cargo" RUSTUP_HOME="$HOME/.rustup" "$HOME/.cargo/bin/rustup" self uninstall -y </dev/null; then
    REMOVED=$((REMOVED + 1))
  else
    warn "rustup reported a problem; see above."; FAILED=$((FAILED + 1))
  fi
}

remove_bun() {
  [ -x "$HOME/.bun/bin/bun" ] || return 0
  head_ "bun"
  show "$HOME/.bun"
  warn "Other projects may use it. Programs from 'bun add -g' go too."
  ask "Remove bun and its lines in ~/.zshrc?" || return 0
  take "$HOME/.bun" || return 0
  # The lines bun's installer writes, whichever way it spelled the home folder.
  # shellcheck disable=SC2016
  drop_lines "$HOME/.zshrc" '# bun completions' '# bun' \
    '[ -s "'"$HOME"'/.bun/_bun" ] && source "'"$HOME"'/.bun/_bun"' \
    '[ -s "$HOME/.bun/_bun" ] && source "$HOME/.bun/_bun"' \
    'export BUN_INSTALL="$HOME/.bun"' 'export BUN_INSTALL="'"$HOME"'/.bun"' \
    'export PATH="$BUN_INSTALL/bin:$PATH"'
}

remove_brew() {
  local p dir
  [ -n "$BREW" ] || return 0
  for p in $BREW_PACKAGES; do
    "$BREW" list --versions "$p" >/dev/null 2>&1 || continue
    head_ "Homebrew: $p"
    warn "Other projects may use it."
    [ "$p" = gh ] && say "  Its GitHub sign-in stays behind; run 'gh auth logout' first to end that too."
    [ "$p" = ffmpeg ] && exists "$REEL" && say "  The launch video project in $REEL needs it to make the video again."
    ask "Uninstall $p?" || continue
    if [ "$DRY" = 1 ]; then say "  would run: brew uninstall $p"; continue; fi
    if "$BREW" uninstall "$p" </dev/null; then REMOVED=$((REMOVED + 1)); else
      warn "Homebrew did not remove $p; the reason is above."; FAILED=$((FAILED + 1))
    fi
  done
  head_ "Homebrew itself"
  say "  This script doesn't remove it. What the packages above needed goes with: brew autoremove"
  say "  To remove all of Homebrew, run its own uninstaller:"
  # shellcheck disable=SC2016
  say '    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/uninstall.sh)"'
  dir=$(/usr/bin/dirname "$BREW")
  if [ -f "$HOME/.zprofile" ] && /usr/bin/grep -qF "$dir/brew shellenv" "$HOME/.zprofile"; then
    say "  ~/.zprofile has a line that puts Homebrew's programs on your PATH."
    warn "Take it out only if you remove Homebrew: without it, 'brew' and what it installed aren't found."
    if ask "Take that line out of ~/.zprofile?"; then
      drop_lines "$HOME/.zprofile" 'eval "$('"$dir"'/brew shellenv)"' 'eval "$('"$dir"'/brew shellenv zsh)"'
    fi
  fi
  return 0
}

# Named so nobody forgets them, and left alone.
mention_kept() {
  head_ "Left alone on purpose"
  say "  SSH keys. If you made one only for Tesseract, delete it yourself, here and on GitHub."
  [ "$TOOLS" = 1 ] || say "  Rust, bun and the Homebrew packages, which other projects may use. To be asked about them: --tools"
  if exists "$HOME/Library/Caches/desktop" || exists "$HOME/Library/WebKit/desktop"; then
    say "  ~/Library/Caches/desktop and ~/Library/WebKit/desktop: 'bun run dev' makes them, but so does any"
    say "  other program called just 'desktop'."
  fi
  if exists "$REEL"; then
    show "$REEL"
    say "  Your launch video project, and the only copy of it. Copy it elsewhere before you delete it by hand."
  fi
  if exists "$XCODE"; then
    say "  $XCODE, with its iOS simulator component (about 8 GB more)."
    say "  To remove them by hand: the iOS component first, in Xcode > Settings > Components, then drag"
    say "  Xcode to the Trash. Other projects may use both."
  fi
  return 0
}

finish() {
  head_ "Done"
  if [ "$DRY" = 1 ]; then say "Dry run: nothing was removed or changed."; return; fi
  say "$REMOVED removed or changed, $FAILED problems."
  say "Xcode's command line tools were here before and were left alone."
}

main() {
  local real here arg

  for arg in "$@"; do
    case "$arg" in
      --dry-run) DRY=1 ;;
      --tools) TOOLS=1 ;;
      -h|--help) /usr/bin/sed -n '3,12p' "$0" | /usr/bin/sed 's/^# \{0,1\}//'; exit 0 ;;
      *) say "Unknown option: $arg (only --dry-run and --tools)"; exit 2 ;;
    esac
  done
  [ "$(/usr/bin/uname -s)" = Darwin ] || { say "This is for macOS only."; exit 2; }
  [ "$(/usr/bin/id -u)" != 0 ] || { say "Run this as yourself, without sudo."; exit 2; }

  HOME="${HOME:-}"
  while [ "${HOME%/}" != "$HOME" ]; do HOME="${HOME%/}"; done
  case "$HOME" in /*/*) ;; *) say "HOME is not a home folder: '$HOME'"; exit 2 ;; esac
  case "$HOME/" in */../*|*/./*|*//*) say "HOME is not a plain path: '$HOME'"; exit 2 ;; esac
  { [ -d "$HOME" ] && [ -O "$HOME" ]; } || { say "HOME is not a folder of yours: '$HOME'"; exit 2; }
  export HOME
  SUPPORT="$HOME/Library/Application Support"

  here=$(cd "$(/usr/bin/dirname "$0")/.." 2>/dev/null && pwd -P)
  real=$(/usr/bin/id -P | /usr/bin/cut -d: -f9)
  APPS="$HOME/Applications"; CHECKOUT="$HOME/Developer/Tesseract"; BREW=""; LAUNCHCTL=""
  if [ "$HOME" -ef "$real" ]; then
    APPS=/Applications
    [ -f "$here/apps/desktop/src-tauri/tauri.conf.json" ] && CHECKOUT="$here"
    for BREW in /opt/homebrew/bin/brew ""; do [ -x "$BREW" ] && break; done
    LAUNCHCTL=/bin/launchctl
  else
    say "Test run: HOME is $HOME, not yours ($real)."
  fi
  APPS="${TESSERACT_UNINSTALL_APPS:-$APPS}"
  CHECKOUT="${TESSERACT_UNINSTALL_CHECKOUT:-$CHECKOUT}"
  BREW="${TESSERACT_UNINSTALL_BREW:-$BREW}"
  LAUNCHCTL="${TESSERACT_UNINSTALL_LAUNCHCTL:-$LAUNCHCTL}"
  APP="$APPS/Tesseract.app"
  XCODE="$APPS/Xcode.app"
  REEL="$HOME/TesseractReel"
  /usr/bin/grep -qs '"com.v3sper.tesseract"' "$CHECKOUT/apps/desktop/src-tauri/tauri.conf.json" || CHECKOUT=""

  # The checkout may go away under this script, so don't stand in it.
  cd "$HOME" || exit 2

  say "Removes Tesseract from this Mac. Every question defaults to No."
  [ "$DRY" = 1 ] && say "DRY RUN: nothing will be removed."
  find_everything
  list_everything
  ask_to_quit

  remove_app
  remove_login_item
  remove_vaults
  remove_ai_dirs
  remove_app_data
  remove_library
  remove_ios_build
  remove_checkout
  if [ "$TOOLS" = 1 ]; then
    remove_bun_cache
    remove_rust
    remove_bun
    remove_brew
  fi
  mention_kept
  finish
  [ "$FAILED" = 0 ]
}

# The whole file is read before anything runs, so removing the checkout can't cut it short.
main "$@"; exit $?
