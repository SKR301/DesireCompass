function radians(degrees) {
  return (degrees * Math.PI) / 180;
}

export function distanceBetween(first, second) {
  const earthRadiusMetres = 6_371_000;
  const latitudeDifference = radians(second.latitude - first.latitude);
  const longitudeDifference = radians(second.longitude - first.longitude);
  const firstLatitude = radians(first.latitude);
  const secondLatitude = radians(second.latitude);
  const haversine =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDifference / 2) ** 2;

  return earthRadiusMetres * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function bearingBetween(first, second) {
  const firstLatitude = radians(first.latitude);
  const secondLatitude = radians(second.latitude);
  const longitudeDifference = radians(second.longitude - first.longitude);
  const y = Math.sin(longitudeDifference) * Math.cos(secondLatitude);
  const x =
    Math.cos(firstLatitude) * Math.sin(secondLatitude) -
    Math.sin(firstLatitude) * Math.cos(secondLatitude) * Math.cos(longitudeDifference);

  return (Math.atan2(y, x) * 180) / Math.PI;
}

export function normalizeDegrees(degrees) {
  return ((degrees % 360) + 360) % 360;
}

export function formatDistance(metres) {
  if (metres < 1_000) return `${Math.round(metres)} m`;
  return `${(metres / 1_000).toFixed(1)} km`;
}

export function locationFromPosition(position) {
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
  };
}

export function selectNearestShop(location, elements) {
  if (elements.length === 0) return null;

  const withDistance = elements.map((element) => ({
    location: element.location,
    distance: distanceBetween(location, element.location),
  }));
  withDistance.sort((first, second) => first.distance - second.distance);
  const nearest = withDistance[0];

  return {
    location: nearest.location,
    distance: nearest.distance,
    bearing: normalizeDegrees(bearingBetween(location, nearest.location)),
  };
}
