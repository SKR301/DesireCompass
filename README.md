# DesireCompass

DesireCompass is a minimal installable PWA that points toward the nearest mapped alcohol retail shop and shows its straight-line distance.

## Run locally

The app is static and has no application backend. From this directory, start a local static server for layout and browser testing:

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000` on the same computer. Mobile location and compass APIs require a secure context, so a phone needs to open the app from an HTTPS origin for real sensor testing. No hosting or deployment is configured by this project yet.

## Test

The user-facing flow tests use Node's built-in test runner and have no external dependencies:

```sh
npm test
```

### Simulate compass on desktop

Desktop browsers usually lack a magnetometer, so the app shows a non-blocking compass warning after 5 seconds. You can fake a location in Chrome DevTools (**More tools → Sensors**) and dispatch an absolute orientation event in the Console at any time (the app will recover automatically when it arrives):

```js
window.dispatchEvent(
  new DeviceOrientationEvent("deviceorientationabsolute", { alpha: 90, absolute: true }),
);
```

## Data source

Nearby shops are read directly from a free public OpenStreetMap Overpass endpoint. Shop coverage and service availability are best effort. The page credits OpenStreetMap contributors.
