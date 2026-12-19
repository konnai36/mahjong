#!/usr/bin/env python3
"""Read-only OTSUKI v6 snapshot comparison. Never decides which record wins."""
import argparse
import collections
import hashlib
import json
import pathlib
import sqlite3

def load(path):
    db = sqlite3.connect(pathlib.Path(path).resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA query_only=ON")
    db.execute("BEGIN")
    if db.execute("PRAGMA quick_check").fetchall()[0][0] != "ok" or db.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError(f"{path}: DB integrity check failed")
    if db.execute("PRAGMA user_version").fetchone()[0] != 6:
        raise ValueError(f"{path}: expected schema v6, adapt offline before comparing")
    tables = [x[0] for x in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    rows = {t: [dict(r) for r in db.execute('SELECT * FROM "' + t.replace('"', '""') + '"')] for t in tables}
    db.close()
    return rows

def key_index(rows, key, val):
    out = {}
    for row in rows:
        k = key(row)
        if k in out:
            raise ValueError(f"Ambiguous comparison key: {k!r}")
        out[k] = val(row)
    return out

def normalize(rows):
    groups = {r["id"]: r["name"] for r in rows["user_groups"]}
    members = {r["id"]: r["member_no"] for r in rows["members"]}
    clubs = {r["id"]: (groups[r["group_id"]],r["name"]) for r in rows["clubs"]}
    sessions = {r["id"]: (*clubs[r["club_id"]],r["date"],r["number"]) for r in rows["sessions"]}
    tables = {r["id"]: (*sessions[r["session_id"]],r["number"]) for r in rows["game_tables"]}
    round_keys = {r["id"]: (*tables[r["table_id"]],r["number"]) for r in rows["rounds"]}
    results = collections.defaultdict(list)
    for r in rows["results"]:
        results[r["round_id"]].append((r["seat"],members[r["member_id"]],r["score"]))
    source = {r["round_id"]: {k:v for k,v in r.items() if k!="round_id"} for r in rows["historical_round_sources"]}
    revisions = collections.defaultdict(list)
    for r in rows["revisions"]:
        payload = json.loads(r["payload"])
        for e in payload.get("entries", []):
            e["memberNo"] = members.get(e.pop("memberId"), "MISSING")
        revisions[r["round_id"]].append((r["version"],r["action"],payload,r["created_at"]))
    def round_value(r):
        return {**{k:v for k,v in r.items() if k not in ("id","table_id","number")},
                "entries": sorted(results[r["id"]]), "historical_source":source.get(r["id"]),
                "revisions": sorted(revisions[r["id"]],key=lambda x:x[0])}
    return {
        "members":key_index(rows["members"],lambda r:(r["member_no"],),
            lambda r:{"group":groups[r["group_id"]],"name":r["name"],"inactive":r["inactive"]}),
        "groups":key_index(rows["user_groups"],lambda r:(r["name"],),lambda r:{k:v for k,v in r.items() if k!="id"}),
        "clubs":key_index(rows["clubs"],lambda r:clubs[r["id"]],lambda r:json.loads(r["config"])),
        "sessions":key_index(rows["sessions"],lambda r:sessions[r["id"]],
            lambda r:{**{k:v for k,v in r.items() if k not in ("id","club_id","date","number","config")},"config":json.loads(r["config"])}),
        "tables":key_index(rows["game_tables"],lambda r:tables[r["id"]],
            lambda r:{k:v for k,v in r.items() if k not in ("id","session_id","number")}),
        "rounds":key_index(rows["rounds"],lambda r:round_keys[r["id"]],round_value),
        "chips":key_index(rows["chip_adjustments"],lambda r:(*sessions[r["session_id"]],members[r["member_id"]]),lambda r:r["chips"]),
        "settlements":key_index(rows["settlements"],lambda r:(*sessions[r["session_id"]],members[r["member_id"]]),
            lambda r:{k:v for k,v in r.items() if k not in ("session_id","member_id")}),
    }

def compare(a,b):
    report={}
    for category in a:
        x,y=a[category],b[category]
        same=[k for k in x.keys()&y.keys() if x[k]==y[k]]
        conflicts=[{"key":k,"production":x[k],"preview":y[k]} for k in sorted(x.keys()&y.keys()) if x[k]!=y[k]]
        only_a=[{"key":k,"value":x[k]} for k in sorted(x.keys()-y.keys())]
        only_b=[{"key":k,"value":y[k]} for k in sorted(y.keys()-x.keys())]
        report[category]={"same_count":len(same),"production_only":only_a,"preview_only":only_b,"conflicts":conflicts}
    # A round might have been entered onto a different table or at a different sequence.
    # Identical point signatures are candidates only: multiple distinct games can have identical scores.
    def sig(k,v):
        return (*k[:4],v["mode"],v["scoring_version"],tuple(sorted((n,s) for _,n,s in v["entries"])))
    ix=collections.defaultdict(list)
    for k,v in a["rounds"].items(): ix[sig(k,v)].append(k)
    report["possible_round_duplicates_other_table_or_number"]=[
        {"preview_key":k,"production_keys":[p for p in ix[sig(k,v)] if p!=k]}
        for k,v in b["rounds"].items() if any(p!=k for p in ix[sig(k,v)])]
    return report

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("production"); p.add_argument("preview")
    p.add_argument("--report",required=True,help="private new JSON file containing score and member data")
    args=p.parse_args()
    a,b=load(args.production),load(args.preview)
    report=compare(normalize(a),normalize(b))
    report["raw_table_counts"]={"production":{t:len(r) for t,r in a.items()},"preview":{t:len(r) for t,r in b.items()}}
    report["snapshot_sha256"]={k:hashlib.sha256(pathlib.Path(v).read_bytes()).hexdigest() for k,v in (("production",args.production),("preview",args.preview))}
    report["not_automatically_merged"]=["operations","deletion_log","sequence_counters","historical_imports","member_numbers","app_settings","revisions"]
    import os
    fd=os.open(args.report,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,"w") as f: json.dump(report,f,ensure_ascii=False,indent=2)
    for key, value in report.items():
        if isinstance(value,dict) and "same_count" in value:
            print(f"{key}: same={value['same_count']} production_only={len(value['production_only'])} preview_only={len(value['preview_only'])} conflicts={len(value['conflicts'])}")
    print("Private comparison report created. No merge or source database write performed.")

if __name__=="__main__":
    main()
