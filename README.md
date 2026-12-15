# Hermes Mobile

An Android client for [Hermes Agent](https://github.com/NousResearch/hermes-agent).

I built this because I hate using Discord to control Hermes from my phone.

<p align="center">
  <img src="docs/conversations.png" width="46%" alt="Hermes conversations, including a running task and an unread Discord thread">
  <img src="docs/chat.png" width="46%" alt="A chat with model and effort controls above the attachment tray">
</p>

## Scope

Start a chat in [Hermes Rune](https://github.com/CoolCoderSuper/hermes-rune) on your PC and pick up the same conversation on your phone.

You can send a screenshot, switch models mid-conversation, and [get notified when Hermes needs your approval](docs/gateway.md#phone-storage-and-alerts). Gateway setup stays on the PC.

[Read status, pins, search, steering, and tasks](docs/gateway.md#phone-storage-and-alerts) are available on Android. Update the companion and the APK together to share read status with Rune.

## Pair your phone

You need a Windows x64 PC with the [Hermes gateway running](docs/gateway.md#set-up-the-windows-pc). Keep the PC awake. Rune is optional.

1. [Build the Windows installer and Android APK](docs/build.md). Both files go in `dist`.
2. Run `Hermes-Mobile-Setup.exe` on your PC. Open **Hermes Mobile** to see the QR code.
3. Install `Hermes-Mobile-Android.apk` on your phone. Tap **Scan QR code** and scan the code on your PC.

Your chats should show up. The Windows companion runs in the system tray and uses [OpenTunnel](https://github.com/anomalyco/opentunnel) so you can connect over mobile data.

Keep the QR code private. A paired phone has full access to your gateway. You can [remove a phone](docs/gateway.md#pair-again) from the Windows companion.

Already have a VPN? [Skip the companion and connect directly](docs/gateway.md#connect-over-a-vpn).
