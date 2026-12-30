# Cam Scan

A document scanner for iPhone that you host on your own computer. The phone opens it in Safari; scans are saved to a folder on the computer and never leave your network.

## Start

Needs [Node.js](https://nodejs.org) 18 or newer. There is nothing to install.

```
node server.js
```

1. Put the iPhone and the computer on the same Wi-Fi.
2. Open the `http://192.168.x.x:8080` address it prints in Safari.
3. Safari warns about the certificate, because the computer made its own. Tap **Show Details → visit this website**.
4. Enter the PIN from the terminal and allow the camera.

If the page doesn't load, allow Node through the computer's firewall (on Windows, for **Private** networks). Guest Wi-Fi often blocks devices from reaching each other.

## Features

- Live page detection, with optional auto capture
- Perspective correction, draggable corners with a magnifier, rotate
- Color (removes shadows), gray, B&W and original filters
- Multi-page documents: add, arrange, delete, re-edit from the original photo
- Import from Photos, or use the iOS camera for full resolution
- Share or download as PDF (Letter, A4 or fit), or share as images

There is no OCR, but iOS Live Text can select text in shared images.

## Options

| Flag | Effect |
| --- | --- |
| `--port 9000` | Use another port. HTTPS uses the next one up (default 8080 and 8081). |
| `--data /path` | Store scans, PIN and certificate elsewhere (default `./data`). |
| `--http` | No HTTPS and no certificate warning, but also no live camera (the iOS camera button still works), no share sheet, and traffic is unencrypted. |

To change the PIN, edit `data/config.json` and restart; every device is signed out. Restart after the computer's network address changes. Back up `data/scans` to keep your documents.

## Tests

```
npm test
```
