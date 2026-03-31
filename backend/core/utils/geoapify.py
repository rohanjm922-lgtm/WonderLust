# core/utils/geoapify.py
import requests
from django.conf import settings
from django.core.cache import cache
import logging

logger = logging.getLogger(__name__)

GEOAPIFY_KEY = getattr(settings, "GEOAPIFY_API_KEY", None)
GEOAPIFY_URL = "https://api.geoapify.com/v2/places"


def _normalize_feature(props):
    """
    Normalize a Geoapify 'properties' object into our minimal place dict.
    """
    # Geoapify sometimes returns wikidata in properties.get('wikidata')
    wikidata = props.get("wikidata") or props.get("osm", {}).get("wikidata")
    image = None
    # Some properties include a 'photo' or 'image' field (rare)
    # We'll generally rely on wikidata -> Wikimedia for images.
    return {
        "name": props.get("name") or props.get("formatted") or "",
        "lat": props.get("lat"),
        "lon": props.get("lon"),
        "address": props.get("address_line2") or props.get("formatted") or "",
        "categories": props.get("categories") or [],
        "distance": props.get("distance"),
        "wikidata": wikidata,
        "raw": props,
        "image": image,
    }


def get_places_geoapify(lat, lon, radius=3000, categories="accommodation.hotel,tourism.attraction", limit=25, use_cache=True):
    """
    Returns a list of normalized place dicts using Geoapify Places API.
    Caches results in Django cache if available.
    """
    if not GEOAPIFY_KEY:
        return []

    cache_key = f"geoapify_places_{lat}_{lon}_{radius}_{categories}_{limit}"
    if use_cache:
        cached = cache.get(cache_key)
        if cached:
            return cached

    params = {
        "categories": categories,
        "filter": f"circle:{lon},{lat},{radius}",
        "limit": limit,
        "apiKey": GEOAPIFY_KEY
    }
    try:
        resp = requests.get(GEOAPIFY_URL, params=params, timeout=10)
        resp.raise_for_status()
        data = resp.json()
        features = data.get("features", [])
        results = []
        for feat in features:
            props = feat.get("properties", {})
            results.append(_normalize_feature(props))

        if use_cache:
            # cache for 15 minutes
            cache.set(cache_key, results, 60 * 15)
        return results
    except Exception as e:
        logger.exception("Geoapify request failed: %s", e)
        return []
