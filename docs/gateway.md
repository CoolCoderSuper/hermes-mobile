# Connect Hermes Mobile to your gateway

## Set up the Windows PC

The companion expects a running Hermes Webapp at `http://127.0.0.1:9120`. If your Webapp already uses a deployment session token and listens on that address, open Hermes Mobile.

1. Open your Hermes home folder. On Windows the default is `%LOCALAPPDATA%\hermes`. If you set `HERMES_HOME`, use that folder instead.
2. Look for `HERMES_DASHBOARD_SESSION_TOKEN` in the `.env` file. Keep the existing value if you have one. If it's missing, run this command in PowerShell 7 to generate a new line for the file.

   ```powershell
   "HERMES_DASHBOARD_SESSION_TOKEN=" + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
   ```

3. Save the line in `.env`. Keep it private. See [Hermes Webapp authentication](https://hermesagent.com/docs/user-guide/features/webapp-auth) for details.
4. For a new local Webapp, run these commands. Changing the host of an existing Webapp to loopback will disconnect clients that use its LAN address.

   ```powershell
   hermes config set webapp.enabled true
   hermes config set webapp.host 127.0.0.1
   hermes config set webapp.port 9120
   hermes gateway restart
   ```

5. Open **Hermes Mobile**. The companion retries while it waits for Hermes. If your Webapp uses a different port, set the Windows user environment variable `HERMES_MOBILE_PORT` and restart the companion.

The installer starts the companion at sign-in. Configure Hermes Agent to start separately. If you see a route conflict, quit any older connector using the same OpenTunnel profile. The companion retries automatically.

## Pair again

<img src="paired.png" width="480" alt="Paired phones on Windows with a Remove button beside each device">

On the phone, open **Gateway settings** and tap **Scan QR code**. Scan the code on the PC. Use this flow after rotating the deployment token or replacing an older script-based connector.

If you cannot use the camera, click **Copy code** on the PC. Transfer it privately to the phone and tap **Connection options**, then **Paste pairing code**. Clear any copies from clipboard history.

Scanning a new code for the same companion address keeps your drafts and alert settings. For a manual connection, both the address and token must match.

**Forget gateway** clears the saved connection and its local data on that phone. Switching gateways or changing a manual token also starts fresh. The phone asks before discarding unsent drafts.

To revoke access, open **Paired phones** on the PC and click **Remove**. That closes the phone's active connections. Uninstalling the Windows companion removes its paired device records and leaves the Hermes configuration and OpenTunnel profile in place.

## Phone storage and alerts

Tap **+** beside the message field to pick photos, take a picture, attach files, or paste an image. A message can include up to 10 attachments, each up to 10 MB. When you send a file, Hermes saves a copy on the PC and adds a file reference to your message.

Unsent text and attachments stay in the app's private storage. Each conversation has its own draft. Open **New conversation** to return to an unsent first message. If a send loses its connection before confirmation, check the conversation before you try again. Hermes may have received it.

A bold title and a dot show the shared Hermes unread status. Open the chat and scroll to the latest reply to clear it. Hold a conversation to mark it read or unread, pin it, or unpin it. Use **Unread** and **Running** to filter the list.

Update the Windows companion together with the phone app. If the companion or Webapp cannot supply shared status, the phone shows a warning. It ignores old phone-only dots. Your drafts and settings stay on the phone.

### Working in a chat

- Tap the search icon to jump to a prompt or search loaded messages. Use the arrows to move between matching messages.
- Tap the layers icon to read subagent chats or inspect running processes. Stopping a process requires confirmation.
- While Hermes is working, type a correction and tap **Steer**. Attachments need a regular message. Tap the percentage beside the model to see context usage when Hermes reports it.
- Check the destination before confirming an external send. Cancel keeps your draft.
- Tap **View** to load a linked image from its host. Tap **Save** on a delivered document to choose an Android folder. Downloads depend on the Webapp's file permissions and have a 16 MB limit.

In **Gateway settings**, turn on **Notifications** and allow the Android permission prompt. While a conversation you opened is running, the Android app keeps a connection to Hermes. A quiet notification shows when the app is listening. Tap a reply or approval alert to return to its conversation. The alert hides the message and command text.

Alerts come from the live connection. If you force-stop the app, remove it from recent apps, or lose connectivity, you may miss an alert. Open the conversation to check for pending requests. Notification delivery does not require a push server.

Review the command, file path, or host before approving a request. If the gateway omits that detail, use Hermes Desktop to review the request.

## Connect over a VPN

For a direct connection, use a Webapp listening on your computer's private VPN address with authentication enabled. Restrict the listener to trusted devices. In **Manual setup**, enter its origin, for example `http://100.64.0.12:9120`, and the deployment session token. Tap **Save and connect**. The app asks you to confirm an HTTP connection to another device. Only accept that warning over an encrypted private network. Use HTTPS elsewhere.

## What crosses the tunnel

The companion uses the hosted relay at `https://opentunnel.xyz` by default. To use a self-hosted relay, set `HERMES_MOBILE_RELAY` to its HTTPS origin and restart the companion.

The relay forwards traffic to the companion. The companion accepts the one-time pairing exchange, socket tickets, and the authenticated gateway WebSocket. It also handles authenticated requests for conversation list metadata and managed file downloads. A paired phone has full gateway access. The deployment token stays on the PC when you pair by QR.

The phone saves its credential in Expo SecureStore. The companion saves device IDs, pairing dates, platform labels, and credential verifiers in `%LOCALAPPDATA%\Hermes Mobile\devices.json`. OpenTunnel keeps the tunnel identity in its own user profile.
