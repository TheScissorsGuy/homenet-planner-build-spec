# HomeNet Planner

## Install

1. Settings › Add-ons › Add-on Store › ⋮ › **Repositories**, add
   `https://github.com/TheScissorsGuy/homenet-planner-build-spec`, then close the dialog.
2. Open **HomeNet Planner** in the store and click **Install**, then **Start**. Turn on **Show in sidebar**.
3. Click **HomeNet** in the sidebar.

You're signed in as your Home Assistant user. The first time a Home Assistant user opens the panel, a HomeNet user
is made for them with the role from **Role for Home Assistant users** (owner by default; only Home Assistant
admins see the panel). Owners can change roles or disable users on HomeNet's Users page.

## Your data

Everything (the database, uploads, plan branches, HomeNet's own backups) lives in the add-on's data folder, which
Home Assistant keeps across updates and includes in its backups. The add-on stops briefly while a Home Assistant
backup copies it, so the database is never copied half-written. Uninstalling the add-on deletes the folder.

## Options

| Option                            | What it does                                                                                                |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Demo house on first start**     | Fill an empty install with the demo house to explore. Turn it off before the first start for an empty plan. |
| **Role for Home Assistant users** | The HomeNet role a Home Assistant user gets on their first visit.                                           |
| **Public URL**                    | How phones, monitoring agents, kiosks and share links reach HomeNet directly (see below).                   |
| **Backup passphrase**             | Encrypts HomeNet's own scheduled backups. Keep a copy elsewhere: without it they can't be restored.         |
| **Largest upload (MB)**           | The biggest file you can upload (floor plan images, attachments).                                           |
| **Log level**                     | How much the add-on logs.                                                                                   |

## Direct access (port 8080)

The sidebar is all most people need. Some things talk to HomeNet directly, on the add-on's own port:

- **Monitoring agents** on your servers and network gear.
- **Kiosk and family status pages**, and **share links**, which open without a Home Assistant login.
- **The phone app** (Settings › Offline & Install), which needs HTTPS: put a reverse proxy with a certificate in
  front of port 8080 and use its address as the public URL.

Set **Public URL** to the address those use (e.g. `http://homeassistant.local:8080`). Left empty, links HomeNet makes
in the sidebar use this host's name on port 8080. On the direct port, people sign in with HomeNet accounts: an owner
creates them on the Users page. If you don't need direct access, clear the port in the add-on's Network settings.

## Good to know

- **Extensions'** panels and widgets don't show in the sidebar (their sandboxed frames can't carry Home Assistant's
  sign-in). Use them on the direct port.
- **The API docs** (`/api/docs`) are best opened on the direct port too.

## No published image?

The store version installs the published image. To build HomeNet on the Home Assistant machine itself instead (a
fork, or unreleased changes), run `pnpm addon:local` in a checkout and copy `dist/ha-addon/homenet_planner_local`
into Home Assistant's `/addons` share; it shows up under **Local add-ons**. The build needs internet access and takes
several minutes on a PC, much longer on a Raspberry Pi.
