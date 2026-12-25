# ResQTrack Mobile USB & Acer Predator Quick Guide (`MOBILE_USB_GUIDE.md`)

Copy and paste each block in **Windows PowerShell** on the **Acer Predator** (Docker host PC).

---

## 1. Start ResQTrack Docker Containers

Run inside your ResQTrack repo folder (`C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ`):

```powershell
cd "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ"

# If offline (images already built):
docker compose up -d

# If online and you want to rebuild backend/frontend changes:
docker compose up -d --build
```

Verify containers are running:
```powershell
docker compose ps
```

---

## 2. Pull Latest Mobile WebView App

Run inside `ResQTrackMobile`:

```powershell
cd "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobile"
git checkout -- package.json package-lock.json
git pull origin main
npm install
```

---

## 3. Enable `adb` & Forward USB Ports

On your **Android Phone**:
1. Turn on **Developer Options** -> **USB Debugging** -> **USB Debugging (Security Settings)**.
2. Plug the phone into the Acer Predator via USB cable and tap **Allow** on *"Allow USB debugging?"*.

In **PowerShell** on the **Acer Predator**:

```powershell
# Add adb to PATH or install Google Platform Tools if missing:
if (Test-Path "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe") {
  $env:Path += ";$env:LOCALAPPDATA\Android\Sdk\platform-tools"
} else {
  winget install Google.PlatformTools
}
```
*(If `winget` just installed `adb`, close and reopen PowerShell, then run the next block.)*

```powershell
adb devices
adb reverse tcp:8081 tcp:8081
adb reverse tcp:1998 tcp:1998
adb reverse tcp:1997 tcp:1997
adb reverse tcp:1996 tcp:1996
adb reverse tcp:1999 tcp:1999
```

---

## 4. Launch Mobile WebView on the Android Phone (No `--web`)

Make sure **Expo Go** is installed on your Android phone, then run:

```powershell
cd "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobile"
npx expo start --localhost --android
```

- In the mobile app top bar, tap **Server** -> select **`USB Civilian (localhost:1998)`** (or **`USB Responder (localhost:1997)`**).
- If launching over **Wi-Fi** instead of USB, run `npx expo start` (no `--web`), scan the QR code in Expo Go, tap **Server**, and connect to `http://<PC_WIFI_IP>:1998` (for example `http://10.0.0.104:1998`).

---

## 5. Clear Sent Reports ONLY (Keep All User Accounts)

```powershell
docker exec -i resqtrack-postgres-primary psql -U postgres -d ResQTrackDb -c "TRUNCATE TABLE \"ReportEvidences\", \"ReportFeedbacks\", \"AlertReadStates\", \"PoliceBlotterEntries\", \"DispatchRequests\", \"Reports\" RESTART IDENTITY CASCADE; UPDATE \"DutyUnits\" SET \"Status\" = 1;"
docker exec -i resqtrack-redis-cache redis-cli FLUSHALL
```
