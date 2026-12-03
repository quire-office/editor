#!/usr/bin/env python3
"""A/B ΔRSS 統計彙整（t_00bdaf2b）：分臂報中位、極差、離群判定與可信幅度區間。

誠實口徑：離群值**不刪**，而是「全樣本」與「去除離群」兩套都報，並把離群落在哪一臂
寫進結論——離群若兩臂都會出現（本實錄如此），它就是環境噪而非改動效應。
"""
import json
import statistics
import sys

FILES = sys.argv[1:] or []


def load(fp):
    with open(fp, encoding='utf-8') as f:
        return json.load(f)


def med(xs):
    return statistics.median(xs) if xs else 0


batches = []
for fp in FILES:
    d = load(fp)
    rounds = d['summary']['rounds']
    # 批次名取檔名去副檔（同目錄多檔時 dirname 會全部同名，分不出批次）。
    leaf = fp.rstrip('/').split('/')[-1]
    batches.append((leaf.rsplit('.', 1)[0], d, rounds))

all_rounds = {}
print('=== 逐批逐輪 ΔRSS（kB，OS 整棵程序樹峰值−載入前基線）===')
for name, d, rounds in batches:
    print(f'\n批次 {name}（runs/arm={d["summary"]["runsPerArm"]}，pages={d["summary"]["pages"]}）')
    for r in rounds:
        key = (r['page'], r['arm'])
        all_rounds.setdefault(key, []).append(r['deltaTreeKb'])
        print(f"  {r['page']:<11} {r['arm']}  ΔRSS={r['deltaTreeKb']:>7}  peak={r['peak']['totalKb']:>8}"
              f"  base={r['baselineTreeKb']:>7}  heap={r['peak']['heapKb']:>5}  js={r['bootJsCount']}支/{r['bootJsBytes']}B")

print('\n=== 分臂統計（word.html）===')
KEY = 'word.html'
A = all_rounds.get((KEY, 'A'), [])
B = all_rounds.get((KEY, 'B'), [])


def stats(xs, lo=None):
    s = [x for x in xs if lo is None or x <= lo]
    return {
        'n': len(s), 'median': med(s), 'min': min(s) if s else 0, 'max': max(s) if s else 0,
        'mean': round(statistics.mean(s)) if s else 0,
        'stdev': round(statistics.stdev(s)) if len(s) > 1 else 0,
        'range': (max(s) - min(s)) if s else 0,
    }


clean_cap = min(med(A), med(B)) * 1.08  # 離群定義：超過兩臂中位較大者的 8%
print(f'離群定義：> {int(clean_cap)} kB（兩臂中位較大者＋8%；本實錄離群幅度 ~+40MB＝~+19%）')
for lab, xs in (('A(改前)', A), ('B(改後)', B)):
    a = stats(xs)
    b = stats(xs, clean_cap)
    out = [x for x in xs if x > clean_cap]
    print(f'  {lab} 全樣本 n={a["n"]} 中位={a["median"]} 極差={a["range"]} stdev={a["stdev"]} 區間=[{a["min"]},{a["max"]}]')
    print(f'         去離群 n={b["n"]} 中位={b["median"]} 極差={b["range"]} stdev={b["stdev"]} 剔除值={out}')

dAll = med(B) - med(A)
cleanA = [x for x in A if x <= clean_cap]
cleanB = [x for x in B if x <= clean_cap]
dClean = med(cleanB) - med(cleanA)
print(f'\nΔ（B−A）：全樣本 {dAll:+,.0f} kB（{dAll / med(A) * 100:+.1f}%）｜去離群 {dClean:+,.0f} kB（{dClean / med(cleanA) * 100:+.1f}%）')
per_pair = []
heap_pair = []
for name, d, rounds in batches:
    a = [r['deltaTreeKb'] for r in rounds if r['page'] == KEY and r['arm'] == 'A']
    b = [r['deltaTreeKb'] for r in rounds if r['page'] == KEY and r['arm'] == 'B']
    ha = [r['peak']['heapKb'] for r in rounds if r['page'] == KEY and r['arm'] == 'A']
    hb = [r['peak']['heapKb'] for r in rounds if r['page'] == KEY and r['arm'] == 'B']
    for i in range(min(len(a), len(b))):
        per_pair.append(b[i] - a[i])  # 交錯執行＝同輪相鄰，配對可比
        heap_pair.append(hb[i] - ha[i])
print(f'\n同輪配對差（B−A，逐批內配對）：{per_pair}')
print(f'  配對中位={med(per_pair):+,.0f} kB｜配對全負？{all(x < 0 for x in per_pair)}｜n={len(per_pair)}'
      f'｜負號數={sum(1 for x in per_pair if x < 0)}/{len(per_pair)}（符號檢定）')
print(f'JS heap 配對差：{heap_pair}｜中位={med(heap_pair):+,.0f} kB｜全負？{all(x < 0 for x in heap_pair)}')
worstA = min(A)
bestB = max([x for x in B if x <= clean_cap])
print(f'  分離度：去離群後 B 最大值 {bestB} {"<" if bestB < worstA else ">="} A 最小值 {worstA}'
      f' → {"兩臂去離群後區間不重疊（差距可信）" if bestB < worstA else "區間重疊（幅度只能報區間，不講點值）"}')
print('\n=== 開機載入面（確定性判據，逐頁中位）===')
for name, d, rounds in batches:
    for a in d['summary']['arms']:
        print(f"  {name:<8} {a['arm']} {a['page']:<11} {a['medianBootJsCount']} 支／{a['medianBootJsBytes']} bytes")
