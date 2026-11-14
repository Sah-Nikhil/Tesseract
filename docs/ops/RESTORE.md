# Restore a Vault with paired phones

Since v0.32, the desktop key belongs to the machine's protected app configuration, not the
Vault backup. Restoring a Vault on another machine or Windows user profile gives the desktop a
new key. The phones still trust the old desktop key and show:

> This doesn't look like your desktop. Re-pair to continue.

If the restored Vault lists live Devices but the desktop key is missing, Phone sync waits for
confirmation before serving. In Settings → Phone sync, confirm that the phones must re-pair.
The desktop Disconnects the old Device rows and creates a new key. This also frees their places
under the Device limit. Show a new Pairing Code, compare the Device Key short code on the phone
and desktop, and approve each phone again. Notes already on a phone stay there when it re-pairs
to the same Vault; unsent changes can sync after re-pairing.

If an existing desktop key is unreadable, Phone sync stays stopped instead of silently making
another key. Settings offers a confirmed identity reset, which Disconnects every Device and
requires the same re-pairing steps. This path and the restore path still need the v0.32 manual
test on a second Windows user profile. The Mac Keychain path is untested on a Mac.
