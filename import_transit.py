"""Build the local bus route index from published GTFS archives."""
import argparse
import csv
from itertools import groupby
import io
import json
import sqlite3
from tempfile import TemporaryDirectory
from pathlib import Path
from shutil import copyfileobj
from urllib.request import urlopen
from zipfile import ZipFile

SOURCE = (
    "https://dts-backend.transportstack.in/api/dataset/otd/download-file?"
    "agency=delhi-buses&category=static_gtfs&filename=delhi_buses_static_gtfs_v1.zip"
)


REGIONAL_SOURCE = "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/maharashtra/"
NETWORKS = {
    "delhi": ("Delhi", SOURCE),
    "pune": ("Pune and Pimpri-Chinchwad", REGIONAL_SOURCE + "pune/bus.zip"),
    "mumbai": ("Mumbai region", REGIONAL_SOURCE + "mumbai/bus.zip"),
}


def rows(archive, name):
    with archive.open(name) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))


def stop_rows(archive):
    for row in rows(archive, "stop_times.txt"):
        yield (row["trip_id"], int(row["stop_sequence"]), row["stop_id"],
               row.get("pickup_type") in (None, "", "0"), row.get("drop_off_type") in (None, "", "0"))


class UnorderedStops(ValueError):
    pass


def trip_patterns(entries, trips, stops):
    patterns = set()
    seen = set()
    for trip, group in groupby(entries, key=lambda row: row[0]):
        if trip not in trips:
            continue
        if trip in seen:
            raise UnorderedStops()
        seen.add(trip)
        ordered = sorted(group, key=lambda row: row[1])
        if len(ordered) >= 2 and all(row[2] in stops for row in ordered):
            patterns.add((*trips[trip], tuple((stop, bool(pick), bool(drop)) for _, _, stop, pick, drop in ordered)))
    return patterns


def read_patterns(archive, trips, stops):
    try:
        return trip_patterns(stop_rows(archive), trips, stops)
    except UnorderedStops:
        # GTFS publishers may interleave trips. Use a temporary disk sort to bound memory.
        with TemporaryDirectory() as directory:
            database = sqlite3.connect(Path(directory) / "stops.sqlite")
            try:
                database.execute("create table stop_times (trip, sequence, stop, pickup, dropoff)")
                database.executemany("insert into stop_times values (?, ?, ?, ?, ?)", stop_rows(archive))
                return trip_patterns(database.execute("select * from stop_times order by trip, sequence"), trips, stops)
            finally:
                database.close()


def read_feed(path, network):
    with ZipFile(path) as archive:
        routes = {
            row["route_id"]: [row["route_short_name"] or row["route_long_name"], row["agency_id"]]
            for row in rows(archive, "routes.txt") if row["route_type"] == "3"
        }
        stops = {
            row["stop_id"]: [row["stop_name"], row.get("stop_code", ""), float(row["stop_lat"]), float(row["stop_lon"])]
            for row in rows(archive, "stops.txt")
        }
        trips = {
            row["trip_id"]: (row["route_id"], row["trip_headsign"])
            for row in rows(archive, "trips.txt") if row["route_id"] in routes
        }
        patterns = read_patterns(archive, trips, stops)
        info = list(rows(archive, "feed_info.txt")) if "feed_info.txt" in archive.namelist() else []
        versions = sorted({row.get("feed_version") or row.get("feed_start_date", "") for row in info} - {""})
    used = {stop[0] for _, _, sequence in patterns for stop in sequence}
    if not used:
        raise ValueError("The feed contains no usable bus trips.")
    prefix = "" if network == "delhi" else network + "-"
    return {
        "version": ", ".join(versions),
        "routes": {prefix + key: value for key, value in routes.items()},
        "stops": {prefix + stop: [*stops[stop], network] for stop in sorted(used)},
        "patterns": [(prefix + route, head, [(prefix + stop, pick, drop) for stop, pick, drop in sequence])
                     for route, head, sequence in sorted(patterns)]
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", type=Path, default=Path("data/delhi-gtfs.zip"), help="Path to the Delhi archive")
    parser.add_argument("--archive-dir", type=Path, default=Path("data"))
    parser.add_argument("--output", type=Path, default=Path("data/transit.json"))
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--network", choices=NETWORKS, action="append", help="Limit import to the named network(s)")
    args = parser.parse_args()
    data = {"version": "", "networks": [], "routes": {}, "stops": {}, "patterns": []}
    for network in args.network or NETWORKS:
        name, source = NETWORKS[network]
        path = args.zip if network == "delhi" else args.archive_dir / f"{network}-gtfs.zip"
        if args.download:
            path.parent.mkdir(parents=True, exist_ok=True)
            partial = path.with_suffix(".part")
            with urlopen(source, timeout=120) as response, partial.open("wb") as target:
                copyfileobj(response, target)
            partial.replace(path)
        imported = read_feed(path, network)
        data["networks"].append({"id": network, "name": name, "version": imported["version"]})
        data["routes"].update(imported["routes"])
        data["stops"].update(imported["stops"])
        data["patterns"].extend(imported["patterns"])
        print(f"{name}: {len(imported['stops'])} platforms, {len(imported['patterns'])} route patterns.", flush=True)
    data["version"] = ", ".join(item["version"] for item in data["networks"] if item["version"])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    partial = args.output.with_suffix(".part")
    with partial.open("w", encoding="utf-8") as output:
        json.dump(data, output, ensure_ascii=False, separators=(",", ":"))
    partial.replace(args.output)


if __name__ == "__main__":
    main()
