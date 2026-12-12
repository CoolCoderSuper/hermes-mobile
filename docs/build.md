# Build Hermes Mobile

Use Windows x64 and PowerShell 7.2 or newer. Run the commands from the repository root. A short checkout path such as `C:\src\hermes-mobile` helps keep Android native build paths within Windows limits.

## Windows installer

Install Go 1.26 and Inno Setup 6. Then run the build script.

```powershell
pwsh -File scripts/build-windows.ps1
```

The script runs the Go tests and creates `dist\Hermes-Mobile-Setup.exe`. The installer includes one Go executable with a Gio interface and a built-in OpenTunnel client. Quit the companion from the system tray before updating. Your pairing records and tunnel profile stay in place.

## Android APK

Install Node.js 24 LTS, JDK 21 and Android Studio with Android SDK Platform 37, Build Tools 37.0.0, and Platform Tools. Accept the Android SDK licenses. Set `JAVA_HOME` to your JDK folder and `ANDROID_HOME` to your SDK folder if the script cannot find them.

```powershell
npm run build:apk
```

The script installs dependencies, checks TypeScript, generates the Android project with Expo, and builds a signed APK for ARM64 phones and x86-64 emulators. It verifies the signing certificate before copying the APK to `dist\Hermes-Mobile-Android.apk`. Keep native changes in Expo configuration or plugins because Expo can regenerate `android`.

To install the build on one connected device with USB debugging enabled, run `npm run build:apk -- -Install`. If you installed a previous debug APK, uninstall that copy first. Android rejects updates signed with a different key. Uninstalling clears the phone's saved pairing.

### Keep the signing key

The first build creates `release.p12` and `password.dpapi` in `%USERPROFILE%\.hermes-mobile-signing`. Keep the key and its password in a secure backup before publishing. The password file works only under the Windows account that created it on that PC. Use the same key for every update. See [Android app signing](https://developer.android.com/studio/publish/app-signing).

To back up the password, use the same Windows account to copy it to a password manager from PowerShell. Run this only on a trusted PC with clipboard sync off. Clear the clipboard and clipboard history afterward.

```powershell
$secret = Get-Content "$env:USERPROFILE\.hermes-mobile-signing\password.dpapi" | ConvertTo-SecureString
[pscredential]::new('release', $secret).GetNetworkCredential().Password | Set-Clipboard
```

To supply an existing key, set `HERMES_KEYSTORE` to its absolute path, `HERMES_KEY_PASSWORD` to the shared store and key password, and `HERMES_KEY_ALIAS` to the key alias. The default alias is `hermes-mobile`. Keep these values out of source control.

## Develop the phone app

```powershell
npm ci
npm test
npm run typecheck
npm start
```

Scan the terminal QR in Expo Go to load the project. Then scan the PC companion's QR inside Hermes Mobile to pair. In Expo Go, tap **+** beside the message field and choose **Paste** to add an image from the clipboard. Keyboard image paste and the Android service that keeps active conversations connected in the background require a native build. The service lives in `modules/hermes-messaging`.

## Prepare an update

Update the version in `app.json` and `package.json`. Increase `expo.android.versionCode` for every Android release. Build both files, test pairing and reconnecting, and attach the installer and APK to the GitHub release. Windows code signing requires a separate publisher certificate.
