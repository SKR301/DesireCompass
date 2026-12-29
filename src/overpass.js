const OVERPASS_URLS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];
const REQUEST_TIMEOUT_MS = 15_000;

function makeOverpassQuery(location, radiusMetres) {
  const latitude = location.latitude.toFixed(6);
  const longitude = location.longitude.toFixed(6);

  return `[out:json][timeout:25];
(
  nwr["shop"~"^(alcohol|wine|beer)$"](around:${radiusMetres},${latitude},${longitude});
  nwr["shop"="beverages"]["drink:alcohol"="yes"](around:${radiusMetres},${latitude},${longitude});
);
out center;`;
}

function elementCoordinates(element) {
  if (Number.isFinite(element.lat) && Number.isFinite(element.lon)) {
    return { latitude: element.lat, longitude: element.lon };
  }
  if (Number.isFinite(element.center?.lat) && Number.isFinite(element.center?.lon)) {
    return { latitude: element.center.lat, longitude: element.center.lon };
  }
  return null;
}

async function requestShopElementsFrom(url, query, fetcher) {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timeout);
  }

  if (!response.ok) throw new Error("shop-data");
  const payload = await response.json();
  if (!Array.isArray(payload.elements)) throw new Error("shop-data");

  return payload.elements
    .map((element) => {
      const coordinates = elementCoordinates(element);
      if (!coordinates) return null;
      return { location: coordinates };
    })
    .filter(Boolean);
}

export async function requestShopElements(location, radiusMetres, fetcher) {
  const query = makeOverpassQuery(location, radiusMetres);
  let lastError = null;

  for (const url of OVERPASS_URLS) {
    try {
      return await requestShopElementsFrom(url, query, fetcher);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error("shop-data");
}
