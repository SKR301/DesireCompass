## Problem Statement

People in Jorhat, Assam need a quick way to find the closest nearby alcohol retail shop without browsing a map or paying for a commercial maps service. They want a minimal phone app that shows which direction to go and the straight-line distance. The same POC should be built so it can later expand beyond Jorhat.

## Solution

Build a minimal, installable PWA for Android and iOS. The app runs in the browser on the device, requests location and compass access, and directly queries a free OpenStreetMap-based shop-data service. It progressively searches radii of 1 km, 2 km, 5 km, and 10 km, stopping at the first radius with results and pointing to the nearest result.

The screen shows the compass and distance only. When there is no result within 10 km, show “No shop within 10km radius” and continue checking while the app remains open. Show a clear reason and a retry action whenever a permission, network, or data-service failure prevents the app from working.

## User Stories

1. As a person in Jorhat, I want the app to find alcohol retail shops near my current location, so that I can locate a nearby shop.
2. As a person opening the app, I want it to request location access, so that it can search from where I am.
3. As a person opening the app, I want it to request compass access, so that the arrow can point toward the selected shop.
4. As a person who grants the required permissions, I want the first search to cover a 1 km radius, so that nearby shops are checked first.
5. As a person with no shop within 1 km, I want the search to expand to 2 km, so that the app can find a slightly farther shop.
6. As a person with no shop within 2 km, I want the search to expand to 5 km, so that the app can continue finding a nearby option.
7. As a person with no shop within 5 km, I want the search to expand to 10 km, so that the POC checks its full search range.
8. As a person with one or more shops in the active radius, I want the app to choose the shop with the shortest straight-line distance, so that the compass points to the nearest result.
9. As a person using the compass, I want the arrow to keep pointing toward the selected shop as I turn, so that I can orient myself.
10. As a person using the compass, I want to see the distance to the selected shop in metric units, so that I can judge how far away it is.
11. As a person whose location changes, I want the app to recalculate after I move 500 metres, so that the selected shop stays relevant to my position.
12. As a person who remains in one place, I want the app to recalculate after one minute, so that newly available or changed results can be found.
13. As a person whose nearest shop changes after a refresh, I want the compass to point to the newly nearest shop, so that the app reflects my current location.
14. As a person with no result within 10 km, I want to see “No shop within 10km radius”, so that I understand the result of the current search.
15. As a person with no result within 10 km, I want the app to keep checking while it remains open, so that it can find shops after I move or data changes.
16. As a person who denies location access, I want a clear explanation that location access is required, so that I know why the app cannot work.
17. As a person who denies compass access, I want a clear explanation that compass access is required, so that I know why the app cannot point toward a shop.
18. As a person without an internet connection, I want a clear connection error and a retry action, so that I know why the shop search is unavailable and can try again.
19. As a person affected by a shop-data service failure, I want a clear service error and a retry action, so that I can tell the difference between no nearby shops and a failed search.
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
- Search progressively in 1 km, 2 km, 5 km, and 10 km radii. Stop expanding at the first radius containing results and select the result with the shortest straight-line distance.
- When a result is selected, display a compass arrow and metric distance. Do not display a shop name or map.
- Re-run the progressive search when either one minute has elapsed or the user has moved 500 metres, whichever happens first. Continue this behavior while the app is in the foreground, including after an empty 10 km result.
- Require location and compass access for the primary experience. If either permission is unavailable or denied, show a clear reason and prevent the app from appearing to work.
- Distinguish an empty search result from location, internet, or shop-data service errors. Show a retry action for failures and retry when connectivity returns.
- Do not create accounts or persist location history. The current coordinates are sent directly to the shop-data service for each nearby query.
- Add a compact OpenStreetMap and contributors attribution with a link to the OpenStreetMap copyright page. OpenStreetMap requires users of its data to provide credit: https://www.openstreetmap.org/copyright.

## Testing Decisions

- Use one user-facing end-to-end PWA seam. Control location, compass permission and events, and shop-data responses, then assert only the behavior visible to the user.
- Cover the 1/2/5/10 km progression, stopping at the first non-empty radius, nearest-result selection, compass direction, distance display, minute and 500-metre refresh triggers, and nearest-result changes.
- Cover the empty 10 km result and continued foreground checking.
- Cover denied location and compass permissions, offline state, shop-data service errors, retry behavior, and retry after connectivity returns.
- Exercise the PWA on Android Chrome and iOS Safari because sensor and permission behavior can differ between mobile browsers.
- No prior test seam or test suite exists in this repository; the PWA end-to-end seam is new.

## Out of Scope

- Worldwide rollout and global search behavior beyond the POC's 10 km radius.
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
