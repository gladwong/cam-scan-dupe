# Cam Scan

A document scanner for iPhone. Use it either way:

- **Installed app:** put it on the Home Screen. Works offline, and scans stay on the phone.
- **From your computer:** run `server.js` and open it in Safari. Scans are saved in a folder on the computer.

## Install on an iPhone

Host the `public` folder on any static HTTPS site (GitHub Pages, Cloudflare Pages, Netlify). There is no build step, and only the app's code is hosted, never your scans. Then:

1. Open the site in Safari on the iPhone.
2. Tap **Share → Add to Home Screen**.
3. Open Cam Scan from its icon and allow the camera.

Deleting the icon deletes its scans, and there is no automatic backup, so share anything important to Files. Updates arrive the next time the app opens online.

## Run from your computer

Needs [Node.js](https://nodejs.org) 18 or newer. There is nothing to install.

```
node server.js --open
```

Or double-click `start-windows.bat` (Windows) or `start-mac.command` (Mac). Your browser opens at `http://localhost:8080`; enter the PIN from the window that appears.

To use it from an iPhone:

1. Put the iPhone and the computer on the same Wi-Fi.
2. Open the `http://192.168.x.x:8080` address it prints in Safari.
3. Safari warns about the certificate, because the computer made its own. Tap **Show Details → visit this website**.
4. Enter the PIN from the terminal and allow the camera.

If the page doesn't load, allow Node through the computer's firewall (on Windows, for **Private** networks). Guest Wi-Fi often blocks devices from reaching each other.

## Features

- Single, batch and ID card scanning (both sides of a card on one sheet at real size)
- Send as PDF: Letter, A4 or fit, 1/2/4 scans per sheet, optional AES-256 password
- Copy text from scans (English OCR, on the device); library search covers it
- Draw a signature once and place it on any page
- Live page detection, with optional auto capture
- Perspective correction, draggable corners with a magnifier, rotate
- Color (removes shadows), gray, B&W and original filters
- Multi-page documents: add, arrange, delete, re-edit from the original photo
- Sharpest-of-five capture, close-focus lens selection and text sharpening
- Import from Photos
- Download the PDF, or send pages as images

The OCR engine (about 7 MB) downloads the first time you use it, then works offline.

## Options (computer mode)

| Flag | Effect |
| --- | --- |
| `--open` | Open the app in this computer's browser. |
| `--port 9000` | Use another port. HTTPS uses the next one up (default 8080 and 8081). |
| `--data /path` | Store scans, PIN and certificate elsewhere (default `./data`). |
| `--http` | No HTTPS and no certificate warning, but also no live camera (the iOS camera button still works), no share sheet, and traffic is unencrypted. |

To change the PIN, edit `data/config.json` and restart; every device is signed out. Restart after the computer's network address changes. Back up `data/scans` to keep your documents.

## Tests

```
npm test
```

## Credits

Fonts (Anton, Bebas Neue, Cormorant Garamond, Inter) are under the SIL Open Font License; see `public/fonts/LICENSES.txt`. Text recognition is [tesseract.js](https://github.com/naptha/tesseract.js) (Apache 2.0).
