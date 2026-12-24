# Fiber Finder

**How close is fiber to my house?**

Type an address and see:

- which internet companies serve it, with connection type, speeds, prices and phone numbers
- how far each fiber company's nearest connected home is, **by road**
- where the national FCC map and the New York State map disagree (New York only)

**Request the records (New York):** [`records.html`](https://xal3xhx.github.io/fiber-finder/records.html) writes ready-to-send Freedom of Information Law (FOIL) requests for the permits and franchise agreements that show who built fiber and cable along your road. It looks up who owns the road, your town, village and county, and the wired companies at your address, then addresses each request to the right office.

**Use it:** https://xal3xhx.github.io/fiber-finder/

Or download the latest zip from [Releases](https://github.com/xal3xhx/fiber-finder/releases), unzip it, and open `index.html`.

## Where the data comes from

| What | Source |
|---|---|
| Providers at an address (New York) | [NY State broadband map](https://mapmybroadband.dps.ny.gov/) (checked per address) |
| Providers everywhere else | [FCC Broadband Data Collection](https://www.fcc.gov/BroadbandData), via Esri Living Atlas (per area, not per address) |
| Address lookup | [Photon](https://photon.komoot.io/) (OpenStreetMap), US Census geocoder |
| Road distance | [OSRM](https://project-osrm.org/) public server |
| Map | [OpenStreetMap](https://www.openstreetmap.org/copyright) |
| Road ownership (records page) | [NYSDOT Roadway Inventory](https://gisportalny.dot.ny.gov/hostingny/rest/services/Roadways/RoadwayData/FeatureServer) |
| Measured speeds | [Ookla open data](https://www.ookla.com/ookla-for-good/open-data), via Esri Living Atlas |
| Prices and phone numbers | Each company's official price label, in [`providers.json`](providers.json) |

There is no server. The page calls these public services directly from your browser.

## Updating prices

Edit `providers.json`, then run `node scripts/build-providers.mjs`. A monthly GitHub Action checks each price-label page and opens an issue when one changes.

## Development

```
node --test tests/*.test.mjs
```

No build step and no dependencies. Open `index.html` directly or serve the folder with any static server.

## License

MIT. Leaflet is BSD-2-Clause.
