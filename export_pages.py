"""Prepare a self-contained GitHub Pages site from the verified baseline."""
import gzip
import base64
import json
import re
import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

from engine import Engine, ROOT, clean


def write_gzip(path, value):
    payload = json.dumps(clean(value), ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
    with gzip.GzipFile(filename=str(path), mode='wb', mtime=0, compresslevel=6) as output:
        output.write(payload)


def export():
    e = Engine()
    # Verify against the actual reference HTML, not merely a self-consistent model.
    html_path = e.source / 'html_preview/거주클러스터_접근성_탐색.html'
    html = html_path.read_text(encoding='utf-8')
    packet = json.loads(gzip.decompress(base64.b64decode(re.search(r'const PACKET="([^"]+)"', html).group(1))))
    if packet['run_id'] != e.manifest['run_id']:
        raise RuntimeError('기준 HTML과 산출물 실행 버전이 다릅니다.')
    html_origins = {row[0]: row for row in packet['origins']}
    html_categories = {row[0]: i for i, row in enumerate(packet['categories'])}
    verified_rows = 0
    for mid in e.raw.columns:
        expected = np.array([html_origins[origin][6][html_categories[mid]][0] for origin in e.ids], dtype=float)
        np.testing.assert_allclose(e.raw[mid], expected, rtol=1e-12, atol=0)
        verified_rows += len(expected)
    out = ROOT / 'docs'
    out.mkdir(exist_ok=True)
    shutil.copytree(ROOT / 'dist', out, dirs_exist_ok=True)
    for name in ['pages-client.js', 'simulation-worker.js']:
        shutil.copyfile(ROOT / name, out / name)
    client = (out / 'pages-client.js').read_text(encoding='utf-8').replace('__DASHBOARD_DATA_VERSION__', e.manifest['run_id'])
    (out / 'pages-client.js').write_text(client, encoding='utf-8')
    index = (out / 'index.html').read_text(encoding='utf-8').replace('<script defer src="app.js">', '<script defer src="pages-client.js"></script><script defer src="app.js">')
    for name in ['pages-client.js', 'app.js']:
        index = index.replace(f'src="{name}"', f'src="{name}?v={e.manifest["run_id"]}"')
    (out / 'index.html').write_text(index, encoding='utf-8')
    (out / '.nojekyll').write_text('', encoding='utf-8')
    data = out / 'data'
    data.mkdir(exist_ok=True)
    mids = list(e.raw.columns)
    origins = e.origins
    ids = e.ids
    market_ids = sorted(e.market_ids)
    market_index = pd.Index(market_ids)
    origins_basic = []
    for row in origins.to_dict('records'):
        i = e.origin_index(row['res_cluster_id'])
        breakdown = sorted([{'mid': mid, 'name': e.industries.set_index('shinhan_mid_code').loc[mid].shinhan_mid_name,
                             'raw': e.raw.iloc[i][mid], 'percentile': e.percentiles.iloc[i][mid]} for mid in mids], key=lambda r: r['percentile'])
        origins_basic.append({'id': row['res_cluster_id'], 'gu': row['gu'], 'dong': row['representative_dong'],
            'population': row['population_estimated'], 'age55plus': row['estimated_age55plus'],
            'disabled': row['estimated_disabled'], 'welfare': row['estimated_welfare'], 'grid_count': row['grid_count'],
            'snap_m': row['origin_snap_m'], 'breakdown': breakdown})
    write_gzip(data / 'common.json.gz', {'meta': e.metadata(), 'origins': origins_basic})
    geography = json.loads((ROOT.parent / 'final_dashboard/cache/geography.json').read_text(encoding='utf-8'))
    write_gzip(data / 'geography.json.gz', geography)
    write_gzip(data / 'all-percentile.json.gz', e.category('all', 'percentile'))
    write_gzip(data / 'all-raw.json.gz', e.category('all', 'raw'))
    market_stats = {}
    for mid in mids:
        print('Industry', mid, flush=True)
        x, stats = e.od(mid)
        st = e.stores[e.stores.shinhan_mid_code.eq(mid)].reset_index(drop=True)
        oi = ids.get_indexer(x.res_cluster_id)
        sj = pd.Index(st.shop_id).get_indexer(x.shop_id)
        coeff = e.coefficients[e.coefficients.shinhan_mid_code.eq(mid)].set_index('origin_gu_code')
        alpha = origins.origin_gu_code.map(coeff.alpha).to_numpy(float)
        beta = origins.origin_gu_code.map(coeff.beta).to_numpy(float)
        write_gzip(data / f'model-{mid}.json.gz', {'method': e.manifest['config']['method'], 'oi': oi, 'sj': sj, 'distance': x.distance_effective_m.to_numpy(float),
            'attractiveness': st.attractiveness_index.to_numpy(float), 'supply': st.supply_units.to_numpy(float),
            'alpha': alpha, 'beta': beta, 'population': e.population, 'baseline': e.raw[mid].to_numpy(float)})
        top = x.sort_values('accessibility_contribution', ascending=False).groupby('res_cluster_id', sort=False).head(5)
        top_groups = {origin: g[['shop_id', 'market_id', 'distance_m', 'potential_demand_at_store', 'accessibility_contribution']].to_dict('records') for origin, g in top.groupby('res_cluster_id', sort=False)}
        f = e.fact[e.fact.shinhan_mid_code.eq(mid)].set_index('res_cluster_id').reindex(ids)
        definitions = [('active', '유효 선택 점포', '개소'), ('nearest', '최근접 보행거리 · 양의 매력도', 'm'),
                       ('weighted_m', '선택확률 가중 평균 매력도', '지수'), ('weighted_q', '이용 예상 점포의 경쟁 수요', '명 상당')]
        arrays = {key: stats[key].to_numpy(float) for key, _, _ in definitions}
        medians = {key: stats[key].median() for key, _, _ in definitions}
        for key, position in [('active', 0), ('nearest', 1), ('weighted_m', 2), ('weighted_q', 3)]:
            expected_median = packet['benchmarks'][html_categories[mid]][position]
            np.testing.assert_allclose(medians[key], expected_median, rtol=1e-11, atol=1e-12, err_msg=f'{mid} benchmark {key}')
        details = []
        for i, origin in enumerate(ids):
            reasons = []
            if arrays['active'][i] == 0:
                reasons.append('보행권 내 양의 매력도를 가진 선택 후보가 없어 계산된 접근성이 0입니다.')
            else:
                if arrays['active'][i] < medians['active']:
                    reasons.append('선택 가능한 유효 점포 수가 서울 인구클러스터 중앙값보다 적습니다.')
                if arrays['nearest'][i] > medians['nearest']:
                    reasons.append('가장 가까운 후보 점포까지의 보행거리가 서울 중앙값보다 깁니다.')
                if arrays['weighted_q'][i] > medians['weighted_q']:
                    reasons.append('선택확률로 가중한 점포의 경쟁 수요가 서울 중앙값보다 큽니다. 접근성은 각 점포의 선택확률과 공급/수요 비율을 함께 반영합니다.')
                if not reasons:
                    reasons.append('단일 변수만으로 낮은 접근성을 설명하기 어렵습니다. 점포별 선택확률과 공급/수요 비율을 함께 확인하세요.')
            expected_row = html_origins[origin][6][html_categories[mid]]
            for key, position in [('active', 2), ('nearest', 3), ('weighted_m', 6), ('weighted_q', 7)]:
                if expected_row[position] is None:
                    assert not np.isfinite(arrays[key][i]), (mid, origin, key)
                else:
                    np.testing.assert_allclose(arrays[key][i], expected_row[position], rtol=1e-11, atol=1e-12, err_msg=f'{mid} {origin} {key}')
            details.append({'metrics': [{'key': key, 'label': name, 'value': arrays[key][i], 'median': medians[key], 'unit': unit} for key, name, unit in definitions],
                'reasons': reasons, 'review': bool(f.accessibility_review_required.iloc[i]), 'low_q_share': f.low_demand_accessibility_share.iloc[i],
                'alpha': alpha[i], 'beta': beta[i], 'top_stores': top_groups.get(origin, [])})
        write_gzip(data / f'category-{mid}.json.gz', {'response': e.category(mid), 'details': details})
        positive = st[st.attractiveness_index.gt(0)]
        med = positive.groupby('market_id').attractiveness_index.median()
        counts = st.groupby('market_id').size()
        market_stats[mid] = {'median': float(positive.attractiveness_index.median()),
            'market_median': med.reindex(market_ids).tolist(), 'counts': counts.reindex(market_ids, fill_value=0).tolist()}

    # Reduce the full walking OD to the exact nearest reference point for each origin/market.
    stores = e.stores.set_index('shop_id')
    minima = {}
    for batch in pq.ParquetFile(e.edge_path).iter_batches(batch_size=300000, columns=['res_cluster_id', 'shop_id', 'distance_m']):
        frame = batch.to_pandas().merge(stores[['market_id', 'longitude', 'latitude']], left_on='shop_id', right_index=True)
        frame = frame[frame.market_id.isin(e.market_ids) & frame.distance_m.le(1900)]
        frame = frame.sort_values(['distance_m', 'shop_id']).drop_duplicates(['res_cluster_id', 'market_id'])
        for r in frame.itertuples(index=False):
            key = (e.origin_index(r.res_cluster_id), str(r.market_id))
            value = (float(r.distance_m), str(r.shop_id), float(r.longitude), float(r.latitude))
            if key not in minima or value[:2] < minima[key][:2]:
                minima[key] = value
    refs = sorted({value[1] for value in minima.values()})
    ref_index = {shop: i for i, shop in enumerate(refs)}
    candidates = [[] for _ in ids]
    for (i, market), (distance, shop, lon, lat) in minima.items():
        candidates[i].append({'market_id': market, 'shop_id': shop, 'ref': ref_index[shop],
            'market_index': int(market_index.get_loc(market)), 'longitude': lon, 'latitude': lat, 'distance_m': distance})
    for rows in candidates:
        rows.sort(key=lambda r: (r['distance_m'], r['shop_id']))
    write_gzip(data / 'candidates.json.gz', {'rows': candidates, 'stats': market_stats})
    reference_od = [{'oi': [], 'distance': []} for _ in refs]
    ref_set = set(refs)
    for batch in pq.ParquetFile(e.edge_path).iter_batches(batch_size=300000, columns=['res_cluster_id', 'shop_id', 'distance_m', 'distance_effective_m']):
        frame = batch.to_pandas()
        frame = frame[frame.shop_id.isin(ref_set) & frame.distance_m.le(1900)]
        for r in frame.itertuples(index=False):
            entry = reference_od[ref_index[str(r.shop_id)]]
            entry['oi'].append(e.origin_index(r.res_cluster_id))
            entry['distance'].append(float(r.distance_effective_m))
    write_gzip(data / 'reference-od.json.gz', reference_od)
    # Golden results stay local, outside the published site.
    cases = []
    for origin, mid in [(str(ids[0]), '22'), (str(ids[0]), '37'), ('split_twice_keep35_구로구_0004', '22'), ('split_twice_keep35_마포구_0050', '22')]:
        c = e.candidates(origin, mid)[0]
        ref = ref_index[c['shop_id']]
        for count in (0, 1, 3):
            result = e.simulate(origin, mid, c['market_id'], c['shop_id'], count, c['default_attractiveness'])
            cases.append({'mid': mid, 'ref': ref, 'origin_index': e.origin_index(origin), 'count': count,
                'attractiveness': c['default_attractiveness'], 'after': [r['after'] for r in result['records']],
                'demands': result['new_store_demands'], 'improved_population': result['improved_population']})
    (ROOT / 'cache').mkdir(exist_ok=True)
    (ROOT / 'cache/pages-reference.json').write_text(json.dumps(clean(cases)), encoding='utf-8')
    summary = {'baseline': e.manifest['run_id'], 'method': e.manifest['config']['method'], 'reference_html_run_id': packet['run_id'], 'reference_html_verified_rows': verified_rows,
               'industries': len(mids), 'origins': len(ids), 'reference_points': len(refs),
               'bytes': sum(p.stat().st_size for p in out.rglob('*') if p.is_file())}
    (out / 'build-info.json').write_text(json.dumps(summary), encoding='utf-8')
    print(json.dumps(summary), flush=True)


if __name__ == '__main__':
    export()
