# catalog/

Built-in catalog packs. Every `*.json` file here is loaded when the server starts (and by `pnpm seed`).

| File           | Pack id        | What's in it                                                                                       |
| -------------- | -------------- | -------------------------------------------------------------------------------------------------- |
| `generic.json` | `core.generic` | Vendor-neutral parts for every category, with typical prices marked "estimate".                    |
| `homelab.json` | `core.homelab` | Popular homelab models. All are flagged **verify specs** and carry no prices: check before buying. |

## Format

```json
{
  "format": "homenet-catalog-pack",
  "formatVersion": 1,
  "pack": { "id": "my.pack", "name": "My pack", "version": "1" },
  "items": [
    {
      "key": "switch-8-poe",
      "category": "switch",
      "name": "8-port PoE+ switch",
      "specs": {
        "ports": [{ "count": 8, "speedMbps": 1000, "media": "rj45", "poe": "at" }],
        "poeBudgetW": 120
      },
      "prices": [{ "store": "Shop", "priceCents": 15000, "currency": "USD", "observedAt": "2026-12-01" }]
    }
  ]
}
```

- `pack.id` is lowercase (`a-z0-9._-`). `key` identifies an item within its pack, so importing a newer
  version of a pack updates items in place and builds that use them keep working.
- `specs` keys are per category (see `shared/src/catalog.ts`); units are base units: mm, g, W, Mbps.
  Unknown keys are kept, so packs written for a newer app version still import.
- A built-in pack is re-imported only when its `version` changes. Prices are added only to items that
  have no price history yet.
- Packs can also be imported and exported from **Build → Catalog**.
