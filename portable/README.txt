HomeNet Planner (portable)
==========================

Plan, document and fix your home network. Everything stays on this PC: no cloud, no account,
nothing sent anywhere.

START
  Windows: double-click HomeNet.cmd.
  Linux:   run ./homenet.sh

  A window opens showing HomeNet's address, and your browser opens HomeNet. The first time,
  create the owner account. Leave the window open while you use HomeNet; close it to stop.
  Starting it again while it's running just opens the browser.

  The first time on Windows:
  - "Windows protected your PC": this copy isn't signed. Click "More info", then "Run anyway".
  - Windows Firewall asks about Node.js: allow it on private networks if you want phones,
    monitoring agents or kiosks to reach HomeNet. Cancel keeps it to this PC only.

YOUR DATA
  Kept in your user folder, so replacing this program folder never touches it:
    Windows: %LOCALAPPDATA%\HomeNet
    Linux:   ~/.local/share/homenet
  To keep the data with the program instead (a USB stick, say), make a folder named "data"
  next to HomeNet.cmd before starting it.

SETTINGS
  homenet.env in the data folder: port, demo house, backup passphrase and more. It's created on
  first start with every option explained. Restart HomeNet after changing it.

UPDATING
  Close HomeNet, delete this folder, unzip the new version in its place, start it. Your data
  stays where it is (copy the "data" folder across if you use one).

REMOVING
  Delete this folder, and the data folder above if you don't want to keep your plan.
