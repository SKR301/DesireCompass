# Project instructions

## Issue tracking

- Track project work in GitHub Issues for `SKR301/DesireCompass`.
- Apply the `ready-for-agent` label to specs that are ready for implementation.
- Use existing triage labels; do not invent new triage labels without updating this file.

## Project vocabulary

- An **alcohol retail shop** is a shop whose primary purpose is selling alcohol. Exclude bars, restaurants, and breweries unless they are mapped as retail shops.
- **Nearest shop** means the alcohol retail shop with the shortest straight-line distance from the user's current location.
- The POC starts in Jorhat, Assam. Worldwide availability is a future goal.

## Product direction

- Build a minimal, installable PWA for Android and iOS.
- Keep the application client-side with no custom app backend. Use a static HTTPS origin and call the free shop-data service directly from the device.
- Keep the POC free, accepting that public OpenStreetMap data services may have coverage and availability limits.
- Fetch nearby alcohol retail POIs incrementally across `1 → 2 → 5 → 10 → 20 → 50 → 100 → 200 → 500 → 1000 → 2000 → 5000 → 10000 → 20000 km`, stopping at the first radius with results and remembering the winning radius for the next refresh.
- Keep this file current when project vocabulary, issue workflow, or architectural decisions change.

## Testing direction

- Prefer one user-facing end-to-end PWA seam for the core flow.
- Control location, compass permission and events, and shop-data responses; verify visible behavior rather than internal implementation details.
- Cover radius progression, nearest-shop selection, refresh triggers, and clear failure states through that seam.
