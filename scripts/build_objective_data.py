# -*- coding: utf-8 -*-
"""Build/refresh objective game data (characters / weapons / artifacts).

Usage:
  python3 scripts/build_objective_data.py
  python3 scripts/build_objective_data.py --genshin-db /path/to/data.min.json

Data source: genshin-db 5.2.18 (game data 7.3, MIT), downloaded from npm on
first run and cached in the system temp directory. Existing ascension/talent
material data in src/data/characters.json and weapons.json is preserved; this
script only enriches it with objective metadata and writes artifacts.json.
"""
import argparse
import datetime as _dt
import io
import json
import os
import tarfile
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "src" / "data"
GENSHIN_DB_VERSION = "5.2.18"
GENSHIN_DB_URL = (
    "https://registry.npmjs.org/genshin-db/-/genshin-db-%s.tgz" % GENSHIN_DB_VERSION
)
GENSHIN_DB_GAME_VERSION = "7.3"


def _unpack_genshin_db(raw):
    if "data" in raw:
        data = raw["data"]
        data["__stats"] = raw.get("stats", {})
        data["__curve"] = raw.get("curve", {})
        return data
    return raw


def load_genshin_db(path=None):
    if path:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
        return _unpack_genshin_db(raw)
    cache = Path(tempfile.gettempdir()) / ("bgi-cultivation-genshin-db-%s.json" % GENSHIN_DB_VERSION)
    if cache.is_file():
        with open(cache, encoding="utf-8") as f:
            raw = json.load(f)
        data = _unpack_genshin_db(raw)
        if "__stats" in data and "__curve" in data:
            return data
    print("Downloading genshin-db %s ..." % GENSHIN_DB_VERSION)
    with urllib.request.urlopen(GENSHIN_DB_URL, timeout=120) as resp:
        blob = resp.read()
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tf:
        member = tf.getmember("package/src/min/data.min.json")
        f = tf.extractfile(member)
        raw = json.loads(f.read().decode("utf-8"))
    packed = {"data": raw["data"], "stats": raw.get("stats", {}), "curve": raw.get("curve", {})}
    cache.write_text(json.dumps(packed, ensure_ascii=False), encoding="utf-8")
    return _unpack_genshin_db(packed)


def dump_single_line(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def item_meta(name, count, materials):
    m = materials.get(name, {})
    return {
        "name": name,
        "count": count,
        "kind": m.get("kind", "other"),
        "region": m.get("region", ""),
        "domain": m.get("domain", ""),
    }


def weapon_ascension(costs, materials):
    stages = []
    flat = {}
    order = []
    for i in range(1, 7):
        stage = []
        for it in costs.get("ascend%d" % i, []) or []:
            stage.append(item_meta(it["name"], it["count"], materials))
            if it["name"] not in flat:
                flat[it["name"]] = 0
                order.append(it["name"])
            flat[it["name"]] += it["count"]
        stages.append(stage)
    ascension = []
    for name in order:
        first = next((x for st in stages for x in st if x["name"] == name), None)
        if first:
            ascension.append({**first, "count": flat[name]})
    return ascension, stages


def enrich_characters(existing, gdb_zh, gdb_en, today):
    by_name = {v["name"]: (k, v) for k, v in gdb_zh["characters"].items()}
    out_chars = {}
    for name, ch in existing["characters"].items():
        hit = by_name.get(name)
        if not hit:
            out_chars[name] = ch
            continue
        key, g = hit
        en = gdb_en["characters"].get(key, {})
        enriched = {
            "id": g.get("id"),
            "nameEn": en.get("name", ""),
            "key": key,
            "elementType": g.get("elementType", ""),
            "weaponTypeCode": g.get("weaponType", ""),
            **ch,
            "substat": {
                "type": g.get("substatType", ""),
                "text": g.get("substatText", ""),
            },
        }
        out_chars[name] = enriched
    return {
        "schemaVersion": 2,
        "gameVersion": GENSHIN_DB_GAME_VERSION,
        "generatedAt": today,
        "source": "genshin-db %s (游戏数据 %s) + 7.3 patch (安娜丝塔夏/达妮卡)"
                  % (GENSHIN_DB_VERSION, GENSHIN_DB_GAME_VERSION),
        "sources": [{
            "id": "genshin-db",
            "version": GENSHIN_DB_VERSION,
            "url": "https://github.com/theBowja/genshin-db",
            "license": "MIT",
            "retrievedAt": today,
        }],
        "count": len(out_chars),
        "characters": out_chars,
    }


def weapon_max_stats(key, g, stats_weapons, curve_weapons):
    """Compute level-90 base ATK / sub-stat from genshin-db base stats + curve."""
    st = (stats_weapons or {}).get(key or "")
    curve90 = (curve_weapons or {}).get("90") or {}
    if not st or not curve90:
        return None
    base = st.get("base") or {}
    curves = st.get("curve") or {}
    atk_curve = curve90.get(curves.get("attack"), 1)
    promo = 0
    for p in st.get("promotion") or []:
        if p.get("maxlevel") == 90:
            promo = p.get("attack", 0)
            break
    base90 = round(float(base.get("attack", 0)) * float(atk_curve) + float(promo))
    spec = float(base.get("specialized", 0) or 0)
    spec_curve_key = curves.get("specialized")
    spec_val = spec * float(curve90.get(spec_curve_key, 1)) if spec_curve_key else spec
    if (g.get("baseStatText") or "").strip().endswith("%"):
        sub_text = "%.1f%%" % (spec_val * 100)
    elif spec_val:
        sub_text = str(int(round(spec_val)))
    else:
        sub_text = ""
    return {"level": 90, "baseAtk": base90, "subStat": sub_text}


def enrich_weapons(existing, gdb_zh, gdb_en, materials, today, stats_weapons=None, curve_weapons=None):
    by_name = {v["name"]: (k, v) for k, v in gdb_zh["weapons"].items()}
    out = {}
    for name, wp in existing["weapons"].items():
        hit = by_name.get(name)
        if not hit:
            out[name] = wp
            continue
        key, g = hit
        en = gdb_en["weapons"].get(key, {})
        refinements = {}
        for n in range(1, 6):
            r = g.get("r%d" % n) or {}
            refinements[str(n)] = {
                "description": r.get("description", ""),
                "values": r.get("values", []),
            }
        r1 = g.get("r1") or {}
        enriched = {
            "id": g.get("id"),
            "nameEn": en.get("name", ""),
            "key": key,
            "rarity": wp.get("rarity", g.get("rarity")),
            "type": wp.get("type", g.get("weaponText")),
            "weaponTypeCode": g.get("weaponType", ""),
            "baseAtk": g.get("baseAtkValue"),
            "subStat": {
                "type": g.get("mainStatType", ""),
                "text": g.get("mainStatText", ""),
                "value": g.get("baseStatText", ""),
            },
            "passive": {
                "name": g.get("effectName", ""),
                "description": r1.get("description", ""),
                "template": g.get("effectTemplateRaw", ""),
                "refinements": refinements,
            },
            **({"maxLevelStats": weapon_max_stats(key, g, stats_weapons, curve_weapons)}
               if weapon_max_stats(key, g, stats_weapons, curve_weapons) else {}),
            "ascension": wp.get("ascension", []),
            "ascensionStages": wp.get("ascensionStages", []),
        }
        out[name] = enriched
    # Include weapons absent from the old material table only when all cost
    # items can be classified from materials.json (currently 7.3 additions).
    for name, hit in by_name.items():
        if name in out:
            continue
        key, g = hit
        asc, stages = weapon_ascension(g.get("costs") or {}, materials)
        if not stages or any(not st for st in stages) or any(it["kind"] == "other" and it["name"] != "摩拉" for st in stages for it in st):
            continue
        en = gdb_en["weapons"].get(key, {})
        refinements = {}
        for n in range(1, 6):
            r = g.get("r%d" % n) or {}
            refinements[str(n)] = {
                "description": r.get("description", ""),
                "values": r.get("values", []),
            }
        r1 = g.get("r1") or {}
        out[name] = {
            "id": g.get("id"),
            "nameEn": en.get("name", ""),
            "key": key,
            "rarity": g.get("rarity"),
            "type": g.get("weaponText"),
            "weaponTypeCode": g.get("weaponType", ""),
            "baseAtk": g.get("baseAtkValue"),
            "subStat": {
                "type": g.get("mainStatType", ""),
                "text": g.get("mainStatText", ""),
                "value": g.get("baseStatText", ""),
            },
            "passive": {
                "name": g.get("effectName", ""),
                "description": r1.get("description", ""),
                "template": g.get("effectTemplateRaw", ""),
                "refinements": refinements,
            },
            **({"maxLevelStats": weapon_max_stats(key, g, stats_weapons, curve_weapons)}
               if weapon_max_stats(key, g, stats_weapons, curve_weapons) else {}),
            "ascension": asc,
            "ascensionStages": stages,
        }
    return {
        "schemaVersion": 2,
        "gameVersion": GENSHIN_DB_GAME_VERSION,
        "generatedAt": today,
        "sources": [{
            "id": "genshin-db",
            "version": GENSHIN_DB_VERSION,
            "url": "https://github.com/theBowja/genshin-db",
            "license": "MIT",
            "retrievedAt": today,
        }],
        "count": len(out),
        "weapons": out,
    }


def build_artifacts(gdb_zh, gdb_en, domains, today):
    by_name = {v["name"]: (k, v) for k, v in gdb_zh["artifacts"].items()}
    by_name_en = {v["name"]: v for v in gdb_en["artifacts"].values()}
    domain_by_set = {}
    for d in gdb_zh["domains"].values():
        if d.get("domainType") != "UI_ABYSSUS_RELIC":
            continue
        for rp in d.get("rewardPreview", []) or []:
            name = rp.get("name")
            if name not in by_name:
                continue
            candidate = {
                "name": d.get("name", ""),
                "entrance": d.get("entranceName", ""),
                "region": d.get("regionName", ""),
                "level": d.get("recommendedLevel", 0),
                "rarity": rp.get("rarity", 0),
                "id": d.get("id", 0),
            }
            prev = domain_by_set.get(name)
            if prev is None or (candidate["rarity"], candidate["level"], candidate["id"]) > (prev["rarity"], prev["level"], prev["id"]):
                domain_by_set[name] = candidate
    sets = {}
    for name, (key, a) in by_name.items():
        en = by_name_en.get(key, {})
        dom = domain_by_set.get(name)
        domain = None
        if dom and dom["entrance"] in domains.get("entrances", []):
            domain = {"name": dom["name"], "entrance": dom["entrance"], "region": dom["region"]}
        pieces = {}
        for slot in ("flower", "plume", "sands", "goblet", "circlet"):
            p = a.get(slot) or {}
            pieces[slot] = {
                "name": p.get("name", ""),
                "relicType": p.get("relicType", ""),
                "relicText": p.get("relicText", ""),
            }
        sets[name] = {
            "id": a.get("id"),
            "nameEn": en.get("name", ""),
            "key": key,
            "rarities": a.get("rarityList", []),
            "slots": ["flower", "plume", "sands", "goblet", "circlet"],
            "effects": {
                "2pc": a.get("effect2Pc", ""),
                "4pc": a.get("effect4Pc", ""),
            },
            "pieces": pieces,
            "domain": domain,
        }
    return {
        "schemaVersion": 1,
        "gameVersion": GENSHIN_DB_GAME_VERSION,
        "generatedAt": today,
        "sources": [{
            "id": "genshin-db",
            "version": GENSHIN_DB_VERSION,
            "url": "https://github.com/theBowja/genshin-db",
            "license": "MIT",
            "retrievedAt": today,
        }],
        "mainStatVocabulary": {
            "sands": ["攻击力%", "元素精通", "元素充能效率", "生命值%", "防御力%"],
            "goblet": [
                "火元素伤害加成", "水元素伤害加成", "风元素伤害加成", "雷元素伤害加成",
                "草元素伤害加成", "冰元素伤害加成", "岩元素伤害加成", "物理伤害加成",
                "攻击力%", "元素精通", "生命值%", "防御力%",
            ],
            "circlet": ["暴击率", "暴击伤害", "攻击力%", "治疗加成", "元素精通", "生命值%", "防御力%"],
        },
        "subStatVocabulary": [
            "攻击力%", "攻击力", "暴击率", "暴击伤害", "元素精通",
            "元素充能效率", "生命值%", "生命值", "防御力%", "防御力",
        ],
        "count": len(sets),
        "sets": sets,
    }


def ensure_artifact_domains(domains, gdb_zh, today):
    existing_entrances = set(domains.get("entrances", []))
    changed = False
    for d in gdb_zh["domains"].values():
        if d.get("domainType") != "UI_ABYSSUS_RELIC":
            continue
        entrance = d.get("entranceName", "")
        if entrance not in existing_entrances:
            domains.setdefault("entrances", []).append(entrance)
            existing_entrances.add(entrance)
            changed = True
        key = d.get("name", "")
        if key and key not in domains.setdefault("domains", {}):
            domains["domains"][key] = {
                "entrance": entrance,
                "region": d.get("regionName", ""),
                "type": "圣遗物",
                "inTp": True,
            }
            changed = True
    if changed:
        domains["entrances"] = sorted(set(domains.get("entrances", [])))
        domains["count"] = len(domains.get("domains", {}))
        domains["generatedAt"] = today
    return changed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--genshin-db", help="path to genshin-db data.min.json")
    args = ap.parse_args()
    today = _dt.date.today().isoformat()
    gdb = load_genshin_db(args.genshin_db)
    gdb_zh, gdb_en = gdb["ChineseSimplified"], gdb["English"]

    characters = json.loads((DATA / "characters.json").read_text(encoding="utf-8"))
    weapons = json.loads((DATA / "weapons.json").read_text(encoding="utf-8"))
    materials_doc = json.loads((DATA / "materials.json").read_text(encoding="utf-8"))
    domains = json.loads((DATA / "domains.json").read_text(encoding="utf-8"))

    chars_out = enrich_characters(characters, gdb_zh, gdb_en, today)
    stats_weapons = (gdb.get("__stats") or {}).get("weapons") or {}
    curve_weapons = (gdb.get("__curve") or {}).get("weapons") or {}
    weapons_out = enrich_weapons(
        weapons, gdb_zh, gdb_en, materials_doc.get("materials", {}), today,
        stats_weapons=stats_weapons, curve_weapons=curve_weapons,
    )
    domains_changed = ensure_artifact_domains(domains, gdb_zh, today)
    artifacts_out = build_artifacts(gdb_zh, gdb_en, domains, today)

    dump_single_line(DATA / "characters.json", chars_out)
    dump_single_line(DATA / "weapons.json", weapons_out)
    if domains_changed:
        dump_single_line(DATA / "domains.json", domains)
    dump_single_line(DATA / "artifacts.json", artifacts_out)
    print("characters: %d, weapons: %d, artifacts: %d, domains: %d%s"
          % (len(chars_out["characters"]), len(weapons_out["weapons"]), len(artifacts_out["sets"]),
             len(domains.get("domains", {})), " (domains updated)" if domains_changed else ""))


if __name__ == "__main__":
    main()
