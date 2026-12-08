# Counter hardware test (Phase 0, step 0.2)

Use this to compare counter hardware before committing to it. Run every test on each counter device and fill in the results table at the end. Claude turns the table into ADR `0005-counter-hardware`.

Spec background: the counter is a PWA with IndexedDB storage plus the local print agent; a Tauri wrapper is the fallback **only** if this test shows browser storage or printing is unreliable (V2.1 §12). Target: scan to cart line under 300 ms (V2.1 §14).

> **Decided (2 Dec 2026), to record in ADR 0005 with the results:**
>
> - Pilot counters are **Windows PCs**. The Android tablet is tested for comparison only; it is not a pilot counter.
> - Pilot receipt and label printers are **Ethernet** printers. USB-only printers are out of scope for now.

## What you need

- Two scanner models (keyboard/HID mode, Enter as suffix)
- One 80 mm receipt printer and one 50 × 25 mm label printer, both with an **Ethernet** port
- One cash drawer, cabled to the receipt printer's drawer port (RJ11/RJ12)
- A Windows PC (the pilot counter) and an Android tablet (test only)
- This repo on the Windows PC, with local setup done ([00-local-setup.md](00-local-setup.md))

The print agent reaches printers over raw TCP, port 9100, which Ethernet receipt and label printers support. USB-only printers are out of scope for now: do not buy or test them. Connect both printers to the same network as the PC with a cable.

Find each printer's IP address: most print a self-test page with the IP when you hold the feed button while switching them on.

All commands below run in PowerShell from the repo root. Type `curl.exe`, not `curl`: in Windows PowerShell `curl` is a different command.

## Test 1 — Scanner speed and accuracy

1. Open `apps/print-agent/samples/scanner-test.html` in the counter browser (Chrome or Edge). It works offline. On the tablet, copy the file over (USB cable, email to yourself) and open it from Downloads.
2. Enter the scanner model. In **Expected code**, type the code you are about to scan.
3. Scan each of these 20 times:
   - the test label's barcode from Test 3 (expected `DEMO-B2411`),
   - the EAN-13 barcode on a real product pack,
   - a GS1 DataMatrix on a medicine pack (2D scanners only).
4. Press **Copy results** and paste them into your notes.

Check:

- [ ] No mismatches. A mismatch usually means the scanner's keyboard layout differs from the device's: set both to the same layout.
- [ ] Median time first key → Enter at or under 100 ms, worst under 200 ms. These leave room inside the 300 ms scan-to-cart target for the app's own work; adjust if you agree different numbers.
- [ ] Tablet: the on-screen keyboard does not cover the field or swallow characters while scanning.

## Test 2 — Receipt printer (ESC/POS)

Start the print agent with your printers' addresses (keep this window open):

```powershell
cd apps/print-agent
go run . -receipt-printer 192.168.1.50:9100 -label-printer 192.168.1.51:9100
```

In a second PowerShell window, from the repo root:

```powershell
curl.exe -i http://127.0.0.1:9311/health
curl.exe -i -H "Origin: http://localhost:5174" --data-binary "@apps/print-agent/samples/test-receipt.bin" http://127.0.0.1:9311/print/receipt
```

Expected: `{"status":"ok"}`, then `HTTP/1.1 202 Accepted` and a receipt. `502 printer unreachable` means the IP or port is wrong or the printer is off.

Check the printout:

- [ ] `HOLA POS` printed bold and double size
- [ ] The line `1234…678` fits on one line (48 characters on 80 mm paper)
- [ ] Prices line up on the right
- [ ] `NOT A FISCAL RECEIPT` / `SI RISITI YA KODI` printed
- [ ] Paper cut (partial cut) after the last line
- [ ] Time from command to finished cut: note it in seconds

## Test 3 — Label printer (ZPL)

With the agent still running:

```powershell
curl.exe -i -H "Origin: http://localhost:5174" --data-binary "@apps/print-agent/samples/test-label.zpl" http://127.0.0.1:9311/print/label
```

Check the label:

- [ ] Product name, `Batch: DEMO-B2411` and `Exp: 30 NOV 2027` readable and inside the label edges
- [ ] Barcode scans as `DEMO-B2411` with both scanners (use it in Test 1)
- [ ] One label per print, no blank label fed after it

The sample assumes a 203 dpi printer. On a 300 dpi printer it prints smaller: note the printer's dpi in the results.

## Test 4 — Cash drawer

Drawers open on a pulse sent through the receipt printer. Most use pin 2; try pin 5 if pin 2 does nothing.

```powershell
curl.exe -i -H "Origin: http://localhost:5174" --data-binary "@apps/print-agent/samples/drawer-kick-pin2.bin" http://127.0.0.1:9311/print/receipt
curl.exe -i -H "Origin: http://localhost:5174" --data-binary "@apps/print-agent/samples/drawer-kick-pin5.bin" http://127.0.0.1:9311/print/receipt
```

- [ ] Drawer opens; note which pin worked
- [ ] Drawer does not open when a normal receipt prints (Test 2)

## Test 5 — PWA install and persistent storage

The service worker only runs in a production build, so build the POS and serve it with Vite's preview server (port 5174 is the origin the print agent allows):

```powershell
pnpm --filter @hola/pos build
pnpm --filter @hola/pos exec vite preview --port 5174 --strictPort
```

### Windows PC

Open http://localhost:5174 in Chrome or Edge.

- [ ] Install: click the install icon in the address bar and install "Hola POS". It must open in its own window with the green "H" icon (a placeholder until real branding exists). After installing, run the persistent-storage check below again: browsers are more likely to grant it to an installed app.
- [ ] Persistent storage: open DevTools (F12) → Console and run:

  ```js
  await navigator.storage.persisted()   // true = the browser will not evict our data
  await navigator.storage.persist()     // asks for it; Chrome decides without a prompt
  await navigator.storage.estimate()    // quota and usage in bytes
  ```

  Record each result. The app also shows "Durable storage was not granted" when it is refused.
- [ ] Offline load: DevTools → Network → set **Offline**, then reload. The app must still load.

### Android tablet (test only)

Not a pilot counter: run these checks for comparison, in case tablets are considered later. Browsers allow service workers and persistent storage only on `https://` or `localhost`. To reach the PC's preview server as `localhost` from the tablet:

1. On the tablet, enable Developer options → USB debugging, and connect it to the PC by USB.
2. On the PC, with [Android platform-tools](https://developer.android.com/tools/releases/platform-tools) installed: `adb reverse tcp:5174 tcp:5174`
3. In Chrome on the tablet, open http://localhost:5174 and repeat the PC checks. For the console, open `chrome://inspect` on the PC and inspect the tablet's tab.

- [ ] Install: Chrome menu → **Install app** (or **Add to Home screen**); the icon appears on the home screen and opens without the browser bar
- [ ] `persisted()`, `persist()`, `estimate()` results
- [ ] Offline load: turn on airplane mode on the tablet (unplug USB first), reopen the app

### Printing from the tablet

Not tested: the tablet is not a pilot counter, so it does not print. The print agent runs on the Windows PC and does not run on Android. If tablets are considered as counters later, printing from them is a new design question.

## Results

Fill in one row per device and test. Give this table and your notes to Claude with: *"Record these hardware results as ADR 0005-counter-hardware, including the decisions at the top of hardware-test.md and whether the Tauri fallback is needed."*

| Device | Test | Model / setting | Result (pass / fail) | Notes (timings, dpi, pin, errors) |
| --- | --- | --- | --- | --- |
| Windows PC | 1 Scanner A | | | median ms, worst ms, mismatches |
| Windows PC | 1 Scanner B | | | |
| Windows PC | 2 Receipt | | | seconds to cut |
| Windows PC | 3 Label | | | dpi |
| Windows PC | 4 Drawer | | | pin 2 / pin 5 |
| Windows PC | 5 PWA | browser + version | | install, persisted, quota, offline load |
| Android tablet (test only) | 1 Scanner A | | | |
| Android tablet (test only) | 1 Scanner B | | | |
| Android tablet (test only) | 5 PWA | browser + version | | |

**Tauri fallback needed?** Yes if, on the Windows PC (the pilot counter), persistent storage is refused, the app fails to load offline, or printing through the agent is unreliable. Tablet results do not decide this.
