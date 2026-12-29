## Problem Statement

People in Jorhat, Assam need a quick way to find the closest nearby alcohol retail shop without browsing a map or paying for a commercial maps service. They want a minimal phone app that shows which direction to go and the straight-line distance. The same POC should be built so it can later expand beyond Jorhat.

## Solution

Build a minimal, installable PWA for Android and iOS. The app runs in the browser on the device, requests location and compass access (tapping the compass on iOS Safari to trigger the motion permission prompt synchronously; auto-starting on Android/desktop), and directly queries a free OpenStreetMap-based shop-data service. It incrementally searches radii across `1 → 2 → 5 → 10 → 20 → 50 → 100 → 200 → 500 → 1000 → 2000 → 5000 → 10000 → 20000 km`, stopping at the first radius with results and pointing to the nearest result.

The screen shows either the metric distance (when a shop is found) or a status/error message at the top, followed by the compass and attribution footer. When expanding past 1 km, show `Search extended till {X} km`. When a larger radius fails after earlier empty radii (or even 20,000 km returns empty), show `No shop within {X} km. Retrying in 1 minute.` and continue checking automatically while the app remains visible and online.

## User Stories

1. As a person in Jorhat, I want the app to find alcohol retail shops near my current location, so that I can locate a nearby shop.
2. As a person opening the app, I want it to request location access, so that it can search from where I am.
3. As a person opening the app, I want it to request compass access, so that the arrow can point toward the selected shop.
4. As a person who grants the required permissions, I want the first search to cover a 1 km radius, so that nearby shops are checked first.
5. As a person with no shop within 1 km, I want the search to expand to 2 km, so that the app can find a slightly farther shop.
6. As a person with no shop within 2 km, I want the search to expand to 5 km, so that the app can continue finding a nearby option.
7. As a person with no shop within smaller radii, I want the search to keep expanding incrementally (`1 → 2 → 5 → 10 → 20 → 50 → 100 → 200 → 500 → 1000 → 2000 → 5000 → 10000 → 20000 km`), showing `Search extended till {X} km`, so that a shop is found even when none is nearby.
8. As a person with one or more shops in the active radius, I want the app to choose the shop with the shortest straight-line distance, so that the compass points to the nearest result.
9. As a person using the compass, I want the arrow to keep pointing toward the selected shop as I turn, so that I can orient myself.
10. As a person using the compass, I want to see the distance to the selected shop in metric units, so that I can judge how far away it is.
11. As a person whose location changes, I want the app to recalculate after I move 500 metres, so that the selected shop stays relevant to my position.
12. As a person who remains in one place, I want the app to recalculate after one minute, so that newly available or changed results can be found.
13. As a person whose nearest shop changes after a refresh, I want the compass to point to the newly nearest shop, so that the app reflects my current location.
14. As a person with no result up to the last successful radius (or 20,000 km), I want to see `No shop within {X} km. Retrying in 1 minute.`, so that I understand the result of the current search.
15. As a person with no result yet, I want the app to keep checking every minute while it remains visible and online, so that it can find shops after I move or data changes.
16. As a person who denies location access, I want a clear explanation that location access is required, so that I know why the app cannot work.
17. As a person who denies compass access, I want a clear explanation that compass access is required, so that I know why the app cannot point toward a shop.
18. As a person without an internet connection, I want a clear connection error that retries automatically when connectivity returns, so that I know why the shop search is unavailable without tapping a button.
19. As a person affected by a shop-data service failure, I want a clear service error that retries automatically in 1 minute, so that I can tell the difference between no nearby shops and a failed search.
20. As a person whose connection returns after an error, I want the app to retry, so that I can continue without restarting it.
21. As a person using the POC, I want the app to avoid accounts and saved location history, so that my location is used only for the nearby search.
22. As a person installing the POC on a phone, I want it to work as a home-screen PWA on Android and iOS, so that I can open it like an app.
23. As a person using the POC, I want it to use free services and require no paid API key, so that I can try it without a bill.
24. As an OpenStreetMap data user, I want the app to credit OpenStreetMap and its contributors, so that the data source is acknowledged.

## Implementation Decisions

- Build a small client-side PWA with plain web technologies and browser APIs; do not add a framework or custom app backend.
- Serve the static app from an HTTPS origin. The user-facing app, location handling, distance calculations, refresh logic, and compass display run on the device.
- Query alcohol retail POIs directly from a free public OpenStreetMap-based data service. Treat coverage and availability as best effort; the POC must work without a paid key or paid service.
- Treat an alcohol retail shop as a shop whose primary purpose is selling alcohol. Exclude bars, restaurants, and breweries unless separately mapped as retail shops.
- Search incrementally via Overpass queries across `1 → 2 → 5 → 10 → 20 → 50 → 100 → 200 → 500 → 1000 → 2000 → 5000 → 10000 → 20000 km`. Stop expanding at the first radius containing results and select the result with the shortest straight-line distance.
- When a result is selected, display only the large metric distance at the top (no `"Nearest shop"` label, shop name, or map) and smoothly rotate the compass needle using `requestAnimationFrame` with shortest-angle wraparound across `359° ↔ 0°`.
- Remember the winning radius for the next 1-minute foreground refresh. Reset back to `1 km` if the remembered radius returns empty or the user moves `500 m` or more.
- Require location and compass access for the primary experience. On iOS Safari, wait for a tap on the compass to call `DeviceOrientationEvent.requestPermission()` synchronously; on other browsers, start automatically. If compass sensor data is delayed past 5 seconds, show a non-blocking warning and recover automatically if heading data arrives later.
- Distinguish an empty search result from location, internet, or shop-data service errors. Retry automatically after 1 minute on shop-data failures and immediately when connectivity returns.
- Do not create accounts or persist location history. The current coordinates are sent directly to the shop-data service for each nearby query.
- Add a compact OpenStreetMap and contributors attribution with a link to the OpenStreetMap copyright page. OpenStreetMap requires users of its data to provide credit: https://www.openstreetmap.org/copyright.

## Testing Decisions

- Use one user-facing end-to-end PWA seam. Control location, compass permission and events, and shop-data responses, then assert only the behavior visible to the user.
- Cover the incremental radius progression (`1 → 2 → 5 → 10 → 20 → ... → 20000 km`), `Search extended till {X} km` status text, stopping at the first non-empty radius, nearest-result selection, shortest-path compass smoothing, distance-only readout, remembered radius on refresh, and movement reset.
- Cover empty results up to `20,000 km`, timeouts after earlier empty radii (`No shop within {X} km. Retrying in 1 minute.`), and continued foreground checking.
- Cover iOS tap-to-start permission flow, denied location and compass permissions, non-blocking missing-sensor recovery, offline state, shop-data service errors, automatic retry, and retry after connectivity returns.
- Exercise the PWA on Android Chrome and iOS Safari because sensor and permission behavior can differ between mobile browsers.

## Out of Scope

- Radii beyond `20,000 km` (Earth's maximum surface distance is ~20,037 km).
- Turn-by-turn or route distance, maps, shop names, reviews, opening hours, or directions to an address.
- Native App Store or Play Store packages.
- Accounts, saved places, location history, analytics, or a custom backend.
- Paid maps, paid APIs, paid hosting, or API keys.
- Background location tracking or background refresh while the app is closed or suspended.
- Offline shop search.

## Further Notes

- Public OpenStreetMap-based endpoints may be slow, rate-limited, unavailable, or incomplete. A missing shop in map data can produce an empty result even when a real shop exists.
- The shop-data service receives the coordinates used for each query. The app itself does not retain a location history.
- Compass and location features require a secure browser context; compass permission may require a direct user gesture on some devices.
- Keep the project-level instructions and vocabulary in AGENTS.md current as the POC evolves.
