#!/usr/bin/env python3
"""Read OTSUKI's legacy workbook without modifying it; output private JSON import candidates.
Requires openpyxl (read-only extraction). Never commit the workbook or generated JSON.
"""
import argparse
import datetime as dt
import json
import re
from collections import OrderedDict
from pathlib import Path
from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

def numeric(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)

def prepare(source):
    wb=load_workbook(source, read_only=True, data_only=True)
    roster_sheet=list(wb["会員リスト"].values)
    event_sheet=list(wb["麻雀"].values)
    def cell(row,col):
        return roster_sheet[row-1][col-1] if row<=len(roster_sheet) and col<=len(roster_sheet[row-1]) else None
    members=[]; member_rows={}
    for row in range(9,len(roster_sheet)+1):
        no,name=cell(row,2),cell(row,3)
        if numeric(no) and no==int(no) and 1<=no<=9999 and isinstance(name,str) and name.strip():
            member_no=f"{int(no):04d}"
            members.append({"memberNo":member_no,"name":name.strip()})
            member_rows[row]=member_no
    if not members or len({m["memberNo"] for m in members})!=len(members) or len({m["name"] for m in members})!=len(members):
        raise ValueError("Roster is empty or has duplicate numbers/names")
    events=[]
    for row in event_sheet[1:]:
        if len(row)>=2 and numeric(row[0]) and isinstance(row[1],(dt.date,dt.datetime)):
            d=row[1].date() if isinstance(row[1],dt.datetime) else row[1]
            events.append((int(row[0]),d))
    starts=[c for c in range(10,len(roster_sheet[7])+1) if cell(8,c)=="参加"]
    imported=[]; held=[]; candidate_count=0; used_dates=set()
    for i,start in enumerate(starts):
        stop=starts[i+1] if i+1<len(starts) else len(roster_sheet[7])+1
        label=str(cell(6,start) or "").strip()
        match=re.match(r"(\d{1,2})/(\d{1,2})",label)
        candidates=[(n,d) for n,d in events if match and (d.month,d.day)==tuple(map(int,match.groups())) and d not in used_dates]
        # The workbook chronologically lists the event blocks. Never guess an unlisted date.
        last=max(used_dates) if used_dates else dt.date.min
        eligible=[(n,d) for n,d in candidates if d>last]
        event=min(eligible,key=lambda p:p[1]) if eligible else None
        issues=[]
        if not event:issues.append({"kind":"date","message":"開催日を確定できない"})
        else:used_dates.add(event[1])
        tables=OrderedDict(); table_key=None; all_entries=set()
        for col in range(start+1,stop):
            rm=re.fullmatch(r"#(\d+)",str(cell(8,col) or ""))
            if not rm:continue
            current=cell(7,col)
            if current is not None and str(current).strip():table_key=str(current).strip()
            key=table_key or "未確定"
            entries=[]; invalid=[]
            for row,no in member_rows.items():
                value=cell(row,col)
                if numeric(value):
                    entries.append({"memberNo":no,"points":value})
                elif value not in (None,""):
                    invalid.append(f"{get_column_letter(col)}{row}")
            if not entries and not invalid:continue
            candidate_count+=1
            ref=f"会員リスト!{get_column_letter(col)}8 ({rm.group(0)})"
            total=sum(e["points"] for e in entries)
            if len(entries)!=4 or abs(total)>0.000001 or invalid:
                issues.append({"kind":"round","sourceRef":ref,"members":len(entries),"total":total,"nonNumericCells":invalid})
            all_entries.update(e["memberNo"] for e in entries)
            tables.setdefault(key,[]).append({"sourceRef":ref,"originalNumber":int(rm.group(1)),"entries":entries})
        tipcol=next((c for c in range(start+1,stop) if str(cell(8,c) or "").upper()=="TIP"),None)
        chips=[]
        if tipcol:
            for row,no in member_rows.items():
                val=cell(row,tipcol)
                if numeric(val):
                    if val!=int(val):issues.append({"kind":"chip","sourceRef":f"{get_column_letter(tipcol)}{row}","message":"整数でないチップ"})
                    if val:chips.append({"memberNo":no,"chips":val})
        rate=cell(6,tipcol) if tipcol else None
        if tipcol and not numeric(rate):issues.append({"kind":"chipRate","message":"チップレート不明"})
        if sum(e["chips"] for e in chips)!=0:issues.append({"kind":"chipTotal","message":"チップ合計が0でない"})
        if any(e["memberNo"] not in all_entries for e in chips):issues.append({"kind":"chip","message":"点数記録のないチップ参加者がある"})
        if not tables:issues.append({"kind":"empty","message":"半荘データなし"})
        ordered=[]
        for key,rounds in tables.items():
            rounds.sort(key=lambda r:r["originalNumber"])
            if len({r["originalNumber"] for r in rounds})!=len(rounds):issues.append({"kind":"roundNumber","table":key,"message":"元半荘番号重複"})
            ordered.append({"label":"元卓 "+key if key!="未確定" else "記録卓（元卓番号不明）","rounds":rounds})
        config={"players":4,"mode":"direct","rate":50,"chips":bool(tipcol),"chipRate":int(rate) if numeric(rate) else 0,"start":25000,"return":30000,"uma":[30,10,-10,-30]}
        item={"sourceKey":f"legacy-roster:{get_column_letter(start)}","number":event[0] if event else None,"date":event[1].isoformat() if event else None,"title":label,"config":config,"tables":ordered,"chips":chips}
        (held if issues else imported).append({"session":item,"issues":issues} if issues else item)
    wb.close()
    return {"format":"otsuki-roster-v1","members":members},{"format":"otsuki-history-v1","sessions":imported,"heldSessions":held,"notes":["会員リストを正本とし、他シートとの重複は登録しない。","最終ポイントを直接使用し、オカ・ウマの再加算を行わない。","元卓が不明な場合は記録卓とし、物理卓を推定しない。","会期番号・日付は開催一覧との照合。レート50円は既存計算式の前提。","不一致のある会期は丸ごと保留。"]},candidate_count

def main():
    p=argparse.ArgumentParser()
    p.add_argument("workbook",type=Path)
    p.add_argument("output",type=Path)
    a=p.parse_args()
    roster,history,count=prepare(a.workbook)
    a.output.mkdir(parents=True,exist_ok=True)
    for name,obj in [("otsuki-roster.json",roster),("otsuki-history.json",history)]:
        (a.output/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"members":len(roster["members"]),"candidate_rounds":count,"importable_sessions":len(history["sessions"]),"importable_rounds":sum(len(t["rounds"]) for s in history["sessions"] for t in s["tables"]),"held_sessions":len(history["heldSessions"]), "held_issues":[{"date":h["session"]["date"],"issues":h["issues"]} for h in history["heldSessions"]]},ensure_ascii=False,indent=2))
if __name__=="__main__":main()
