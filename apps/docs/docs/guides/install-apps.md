---
title: Install apps on phones and computers
description: Every Widefleet app installs on iPhone, iPad, Android, Mac and Windows with its own icon.
lastModified: 2026-11-29
---

Every app you deploy on Widefleet is a web app that colleagues can install on
their phone, tablet or computer. Installed, it opens from its icon in its own
window, like any other app on the device. The same deployment serves the
browser and the installed app, so every deployment reaches both at once.

To build an app for phones, build a Widefleet app as usual and design its pages
for small screens. See [App development](/guides/app-development).

## Install an app

Colleagues open the app once, sign in and add it:

- **iPhone and iPad:** in Safari, tap the menu next to the address bar, then
  **Share → View More → Add to Home Screen → Add**. **Open app** on Home shows
  these steps.
- **Android:** in Chrome, open the menu and choose **Install app**.
- **Chrome and Edge on computers:** choose **Open app** on Home and then
  **Install**, or **Install** in the app's address bar.
- **Safari on Mac:** choose **File → Add to Dock**.

The app now appears on the home screen, in the Dock or taskbar under its
Widefleet name and icon, and opens after the organization's sign-in.

## Set the name and icon

The installed name is the app's Widefleet name. Renaming the app changes it
with the next deployment.

The icon comes from the app's `/favicon.svg`, which both starters include.
Widefleet renders the PNG icons phones need from it when you deploy. To use your
own PNG icons instead, ship `/apple-touch-icon.png`, `/icon-192.png` and
`/icon-512.png`.

To set colors, the start page or other details yourself, ship your own
`/manifest.webmanifest` static file or link a manifest from your pages.
Widefleet then uses yours.

Browsers read an app's name and icon without signing in, so anyone who knows
the app's address can see them. Everything else stays behind sign-in.

## Next step

[Choose who can open the app](/guides/applications#choose-who-can-open-it), then
share its address or [publish it in the app catalog](/guides/applications#make-the-app-discoverable).
