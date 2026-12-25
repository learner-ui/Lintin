"""Bounded regional recall with stable identity and explicit provenance."""

from datetime import UTC, datetime
from itertools import zip_longest

from podcast_news_lab.discovery.apple_directory import AppleDirectoryError


def search_regions(query: str, primary: str) -> tuple[str, ...]:
    chinese = any("\u3400" <= char <= "\u9fff" for char in query)
    candidates = ("cn", "hk", "tw", "us") if chinese else ("us", "gb", "cn")
    return tuple(dict.fromkeys((primary.lower(), *candidates)))[:4]


def regional_search(client, *, query, country, podcast_limit, episode_limit):
    regions = search_regions(query, country)
    snapshots, errors, sources = [], [], []
    for index, region in enumerate(regions):
        try:
            bundle = client.search_content(
                query=query,
                country=region,
                podcast_limit=podcast_limit,
                episode_limit=episode_limit,
                matched_podcast_limit=2 if index == 0 else 0,
            )
            payload = bundle.as_payload()
            snapshots.append((region, payload))
            sources.append(
                {
                    "provider": "apple",
                    "storefront": region,
                    "status": "partial" if bundle.errors else "ok",
                    "podcasts": len(bundle.podcasts),
                    "episodes": len(bundle.episodes),
                }
            )
            errors.extend(f"{region}: {error}" for error in bundle.errors)
        except AppleDirectoryError as error:
            errors.append(f"{region}: {error}")
            sources.append(
                {
                    "provider": "apple",
                    "storefront": region,
                    "status": "error",
                    "podcasts": 0,
                    "episodes": 0,
                }
            )
    if not snapshots:
        raise AppleDirectoryError("; ".join(errors))

    def merge(kind, id_field, alternate_field):
        merged, by_id, by_alternate = [], {}, {}
        # Round-robin avoids one storefront consuming the entire recall cap.
        queues = [
            [(region, rank, item) for rank, item in enumerate(payload[kind], 1)]
            for region, payload in snapshots
        ]
        for row in zip_longest(*queues):
            for candidate in row:
                if candidate is None:
                    continue
                region, rank, item = candidate
                stable, alternate = item[id_field], item.get(alternate_field)
                existing = by_id.get(stable) or (by_alternate.get(alternate) if alternate else None)
                if existing is not None:
                    if region not in existing["source_storefronts"]:
                        existing["source_storefronts"].append(region)
                    by_id[stable] = existing
                    continue
                if len(merged) >= 200:
                    continue
                result = {
                    **item,
                    "country": region,
                    "source_provider": "apple",
                    "source_storefronts": [region],
                    "source_rank": rank,
                }
                merged.append(result)
                by_id[stable] = result
                if alternate:
                    by_alternate[alternate] = result
        return merged

    return {
        "podcasts": merge("podcasts", "collection_id", "feed_url"),
        "episodes": merge("episodes", "track_id", "enclosure_url"),
        "errors": errors,
        "sources": sources,
        "checked_at": datetime.now(UTC).isoformat(),
        "strategy": "apple_regional_round_robin_v1",
        "limit_per_kind": 200,
    }
