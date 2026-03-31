# backend/core/utils/wikimedia.py
import logging
from urllib.parse import quote_plus

import requests
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

WIKIMEDIA_SEARCH = "https://www.wikidata.org/w/api.php"
WIKIMEDIA_IMAGE_API = "https://commons.wikimedia.org/w/api.php"

# Use a descriptive User-Agent per Wikimedia guidelines.
# Replace contact email with a real email if you have one (helps Wikimedia contact you if needed).
DEFAULT_CONTACT = getattr(
    settings, "DEFAULT_FROM_EMAIL", "noreply@wonderlust.com")
WIKIMEDIA_HEADERS = {
    "User-Agent": f"wonderLustApp/1.0 (contact: {DEFAULT_CONTACT})",
    "Accept": "application/json",
}


def get_commons_image_for_wikidata(wikidata_id, use_cache=True):
    """
    Given a Wikidata QID like 'Q12345', return a good image URL from Commons (or None).
    Caches results in Django cache.
    """
    if not wikidata_id:
        return None

    cache_key = f"wikimedia_img_{quote_plus(wikidata_id)}"
    if use_cache:
        cached = cache.get(cache_key)
        if cached is not None:
            return cached

    try:
        # Query Wikidata for 'P18' (image) claim
        params = {
            "action": "wbgetentities",
            "ids": wikidata_id,
            "props": "claims",
            "format": "json",
        }
        r = requests.get(WIKIMEDIA_SEARCH, params=params,
                         headers=WIKIMEDIA_HEADERS, timeout=8)
        r.raise_for_status()
        data = r.json()
        entities = data.get("entities", {})
        ent = entities.get(wikidata_id, {})
        claims = ent.get("claims", {})
        p18 = claims.get("P18")
        if p18 and isinstance(p18, list):
            # P18 first value -> filename
            fname = p18[0].get("mainsnak", {}).get(
                "datavalue", {}).get("value")
            if fname:
                # query commons for file url
                image_url = _get_commons_file_url(fname)
                cache.set(cache_key, image_url, 60 * 60 * 24)
                return image_url
    except requests.HTTPError as e:
        # If Wikimedia returns 4xx/5xx, log and continue to fallback
        logger.warning("Wikidata fetch HTTP error for %s: %s", wikidata_id, e)
    except Exception:
        logger.exception("Failed to fetch Wikimedia image for %s", wikidata_id)

    # negative cache to avoid repeated calls
    cache.set(cache_key, None, 60 * 60)
    return None


def _get_commons_file_url(filename):
    # filename may contain spaces; use proper encoding
    if not filename:
        return None
    try:
        params = {
            "action": "query",
            "format": "json",
            "prop": "imageinfo",
            "titles": f"File:{filename}",
            "iiprop": "url",
        }
        r = requests.get(WIKIMEDIA_IMAGE_API, params=params,
                         headers=WIKIMEDIA_HEADERS, timeout=8)
        r.raise_for_status()
        data = r.json()
        pages = data.get("query", {}).get("pages", {})
        for p in pages.values():
            imageinfo = p.get("imageinfo")
            if imageinfo and isinstance(imageinfo, list):
                return imageinfo[0].get("url")
    except requests.HTTPError as e:
        logger.warning(
            "Wikimedia imageinfo HTTP error for %s: %s", filename, e)
    except Exception:
        logger.exception("Error getting commons file URL for %s", filename)
    return None


def search_commons_image_by_name(name, use_cache=True):
    """
    Best-effort: search Wikimedia Commons for the name and return an image URL.
    Used when no wikidata id is available.

    If Wikimedia fails (403 or other), function attempts a Geoapify fallback (if GEOAPIFY_API_KEY is set).
    """
    if not name:
        return None

    cache_key = f"wikimedia_search_{quote_plus(name)}"
    if use_cache:
        cached = cache.get(cache_key)
        if cached is not None:
            return cached

    # First attempt Wikimedia search
    try:
        params = {
            "action": "query",
            "format": "json",
            "generator": "search",
            "gsrsearch": name,
            "gsrlimit": 5,
            "prop": "imageinfo",
            "iiprop": "url",
        }
        r = requests.get(WIKIMEDIA_IMAGE_API, params=params,
                         headers=WIKIMEDIA_HEADERS, timeout=8)
        r.raise_for_status()
        data = r.json()
        pages = data.get("query", {}).get("pages", {})
        for p in pages.values():
            imageinfo = p.get("imageinfo")
            if imageinfo and isinstance(imageinfo, list):
                url = imageinfo[0].get("url")
                cache.set(cache_key, url, 60 * 60 * 24)
                return url
    except requests.HTTPError as e:
        # Wikimedia often responds 403 when no User-Agent or rate-limited.
        logger.warning("Wikimedia search HTTP error for %r: %s", name, e)
    except Exception:
        logger.exception("Wikimedia search failed for %s", name)

    # Fallback: try Geoapify places search (optional)
    geo_url = _search_geoapify_for_image(name)
    if geo_url:
        cache.set(cache_key, geo_url, 60 * 60 * 24)
        return geo_url

    # If all fails, negative cache short
    cache.set(cache_key, None, 60 * 60)
    return None


def _search_geoapify_for_image(name):
    """
    Try Geoapify Places API for a photo or icon for the place.
    Returns an image URL or None.

    Requires settings.GEOAPIFY_API_KEY to be set.
    """
    api_key = getattr(settings, "GEOAPIFY_API_KEY", "") or None
    if not api_key:
        return None

    try:
        # Geoapify Places endpoint — search by name, small radius/limit to reduce noise.
        # Response structure can vary; we probe properties for likely image keys.
        url = "https://api.geoapify.com/v2/places"
        params = {
            "name": name,
            "limit": 5,
            "apiKey": api_key,
        }
        r = requests.get(url, params=params, timeout=8)
        r.raise_for_status()
        data = r.json()
        features = data.get("features") or []
        for feat in features:
            props = feat.get("properties") or {}
            # Common potential keys for images returned by various providers
            # - 'image' or 'img' (some providers)
            # - 'photos' (list), sometimes present
            # - 'photo' or 'photo.url'
            # We'll check several possibilities defensively.
            if "photo" in props and isinstance(props["photo"], dict):
                # Geoapify may return 'photo': {'url': '...'}
                url_candidate = props["photo"].get(
                    "url") or props["photo"].get("source")
                if url_candidate:
                    return url_candidate
            if "photos" in props and isinstance(props["photos"], list) and props["photos"]:
                first = props["photos"][0]
                # If photos are dicts with url key
                if isinstance(first, dict):
                    url_candidate = first.get("url") or first.get(
                        "source") or first.get("thumbnail")
                    if url_candidate:
                        return url_candidate
                elif isinstance(first, str):
                    return first
            # check common keys
            for key in ("image", "img", "thumbnail", "photo_url", "image_url"):
                if key in props and props[key]:
                    return props[key]
        # nothing found
        return None
    except requests.HTTPError as e:
        logger.warning("Geoapify HTTP error for %r: %s", name, e)
    except Exception:
        logger.exception("Geoapify search failed for %s", name)
    return None
