"""Local MH3SFCA dashboard engine. Reads baseline files without modifying them."""
from __future__ import annotations

import json
import os
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parent
WORKSPACE = ROOT.parent


def clean(value):
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [clean(v) for v in value]
    if isinstance(value, (np.bool_,)):
        return bool(value)
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return float(value) if np.isfinite(value) else None
    if value is pd.NA:
        return None
    return value


def lower_decile(values, population):
    values = np.asarray(values, dtype=float)
    valid = np.isfinite(values) & (np.asarray(population) > 0)
    threshold = float(np.quantile(values[valid], 0.10)) if valid.any() else None
    selected = valid & (values <= threshold) if threshold is not None else np.zeros(len(values), bool)
    return selected, threshold, valid


def improved_vulnerable_population(origins, improved):
    totals = {}
    for key, column in [('age55plus', 'estimated_age55plus'), ('disabled', 'estimated_disabled'), ('welfare', 'estimated_welfare')]:
        values = origins.loc[np.asarray(improved, dtype=bool), column].to_numpy(float)
        totals[key] = float(values.sum()) if (np.isfinite(values) & (values >= 0)).all() else None
    return totals


def mh3sfca(oi, sj, distance, attractiveness, alpha, beta, population, supply):
    """v3: log-space Huff normalization, then sum(H * S/Q)."""
    n = len(population)
    weight_log = -beta * np.log(np.maximum(distance, 10.0))
    active = attractiveness > 0
    logu = np.full(len(oi), -np.inf)
    logu[active] = alpha[active] * np.log(attractiveness[active]) + weight_log[active]
    maxima = np.full(n, -np.inf)
    np.maximum.at(maxima, oi, logu)
    u = np.zeros(len(oi))
    u[active] = np.exp(logu[active] - maxima[oi[active]])
    denominator = np.bincount(oi, weights=u, minlength=n)
    p = np.divide(u, denominator[oi], out=np.zeros(len(oi)), where=denominator[oi] > 0)
    q = np.bincount(sj, weights=population[oi] * p, minlength=len(supply))
    ratio = np.divide(supply, q, out=np.zeros(len(q)), where=q > 0)
    contributions = np.where(active & (q[sj] > 0), p * ratio[sj], 0)
    access = np.bincount(oi, weights=contributions, minlength=n)
    low_contribution = np.bincount(oi, weights=np.where((q[sj] > 0) & (q[sj] < 1), contributions, 0), minlength=n)
    review_share = np.divide(low_contribution, access, out=np.zeros(n), where=access > 0)
    prob_error = float(np.max(np.abs(np.bincount(oi, weights=p, minlength=n)[denominator > 0] - 1))) if (denominator > 0).any() else 0
    demand_error = float(q.sum() - population[denominator > 0].sum())
    if not np.isfinite(access).all():
        raise ValueError('계산 결과가 수치 범위를 초과했습니다. 매력도와 계수를 확인하세요.')
    supply_error = float((access * population).sum() - supply[q > 0].sum())
    return access, q, denominator > 0, review_share, {'probability_max_error': prob_error, 'demand_conservation_error': demand_error,
                                                    'supply_conservation_error': supply_error}


class Engine:
    def __init__(self, data_path=None):
        data_path = data_path or os.environ.get('DASHBOARD_DATA_DIR')
        candidates = sorted((WORKSPACE / 'MH3SFCA_작성본/outputs').glob('*/manifest.json'), reverse=True)
        if data_path:
            candidates = [Path(data_path) / 'manifest.json']
        self.source = next((p.parent for p in candidates if (m := json.loads(p.read_text(encoding='utf-8'))).get('status') == 'complete' and m.get('config', {}).get('method') == 'huff_supply_allocation_v3'), None)
        if self.source is None:
            raise RuntimeError('완료된 v3 산출물이 없습니다. DASHBOARD_DATA_DIR에 huff_supply_allocation_v3 실행 폴더를 지정하세요.')
        self.manifest = json.loads((self.source / 'manifest.json').read_text(encoding='utf-8'))
        self.origins = pd.read_parquet(self.source / 'dim_origin.parquet').sort_values('res_cluster_id').reset_index(drop=True)
        self.ids = pd.Index(self.origins.res_cluster_id)
        self.population = self.origins.population_estimated.to_numpy(float)
        self.fact = pd.read_parquet(self.source / 'fact_origin_industry.parquet')
        self.industries = pd.read_csv(self.source / 'dim_industry.csv', dtype={'shinhan_mid_code': str})
        self.stores = pd.read_parquet(self.source / 'dim_store.parquet')
        self.store_index = self.stores.set_index('shop_id', drop=False)
        self.coefficients = pd.read_csv(self.source / 'audit_coefficient_join.csv', dtype={'origin_gu_code': str, 'shinhan_mid_code': str})
        edge_path = os.environ.get('DASHBOARD_EDGES') or self.manifest['inputs']['edges']['path']
        self.edge_path = Path(edge_path)
        self.lock = threading.RLock()
        self.raw = self.fact.pivot(index='res_cluster_id', columns='shinhan_mid_code', values='accessibility_raw').reindex(self.ids)
        self.percentiles = self.raw.where(pd.Series(self.population > 0, index=self.ids), axis=0).rank(method='average', pct=True) * 100
        self.market_doc = json.loads((self.source / 'dim_market.geojson').read_text(encoding='utf-8'))
        self.market_ids = {str(f['properties']['final_cluster_id']) for f in self.market_doc['features']}
        self.market_fact = pd.read_csv(self.source / 'fact_market_industry.csv', dtype={'market_id': str, 'shinhan_mid_code': str})

    def origin_index(self, origin):
        if origin not in self.ids:
            raise ValueError('존재하지 않는 인구클러스터입니다.')
        return int(self.ids.get_loc(origin))

    def validate_mid(self, mid):
        if mid not in self.raw.columns:
            raise ValueError('분석 대상 업종이 아닙니다.')

    def metadata(self):
        return clean({'run_id': self.manifest['run_id'], 'created_at': self.manifest['created_at'], 'method': self.manifest['config']['method'],
                      'final_formula': self.manifest['config']['final_formula'],
                      'industries': self.industries[['shinhan_mid_code', 'shinhan_mid_name']].to_dict('records'),
                      'districts': sorted(self.origins.gu.unique()), 'origin_count': len(self.ids),
                      'market_count': len(self.market_ids), 'population': self.population.sum(),
                      'radius_m': self.manifest['config']['radius_m'], 'simulation_available': self.edge_path.is_file()})

    def category(self, mid='22', aggregate='percentile'):
        if mid == 'all':
            if aggregate not in ('percentile', 'raw'):
                raise ValueError('잘못된 종합 산정 방식입니다.')
            values = (self.percentiles if aggregate == 'percentile' else self.raw).sum(axis=1, min_count=len(self.raw.columns)).to_numpy(float)
            rows = self.origins.copy()
            rows['reachable_store_count'] = np.nan
            rows['positive_choice_store_count'] = np.nan
            rows['accessibility_review_required'] = self.fact.groupby('res_cluster_id').accessibility_review_required.any().reindex(self.ids).to_numpy()
        else:
            self.validate_mid(mid)
            rows = self.fact[self.fact.shinhan_mid_code.eq(mid)].set_index('res_cluster_id').reindex(self.ids).reset_index()
            values = rows.accessibility_raw.to_numpy(float)
        weak, threshold, valid = lower_decile(values, self.population)
        percentile = pd.Series(values).where(valid).rank(method='average', pct=True).to_numpy() * 100
        records = []
        order = pd.Series(values).rank(method='min').to_numpy()
        for i, r in enumerate(rows.to_dict('records')):
            records.append({'id': self.ids[i], 'gu': r['gu'], 'dong': r['representative_dong'],
                            'label': f"{r['representative_dong']} · {str(self.ids[i]).split('_')[-1]}",
                            'lon': r['longitude'], 'lat': r['latitude'], 'population': r['population_estimated'],
                            'value': values[i], 'percentile': percentile[i], 'weak': bool(weak[i]),
                            'rank': order[i], 'reachable': r['reachable_store_count'],
                            'active': r['positive_choice_store_count'], 'review': bool(r['accessibility_review_required'])})
        return clean({'mid': mid, 'aggregate': aggregate, 'threshold': threshold, 'valid_count': int(valid.sum()),
                      'weak_count': int(weak.sum()), 'weak_population': self.population[weak].sum(),
                      'weak_share': float(weak.sum() / valid.sum() * 100), 'records': records})

    @lru_cache(maxsize=2)
    def od(self, mid):
        self.validate_mid(mid)
        cols = ['res_cluster_id', 'shop_id', 'distance_m', 'distance_effective_m', 'alpha', 'beta', 'market_id',
                'attractiveness_index', 'huff_probability', 'potential_demand_at_store', 'supply_units_at_store', 'accessibility_contribution']
        x = pd.read_parquet(self.source / f'od_contributions/industry_{mid}.parquet', columns=cols)
        positive = x[x.attractiveness_index.gt(0)]
        nearest = positive.groupby('res_cluster_id').distance_m.min().reindex(self.ids)
        active = positive.groupby('res_cluster_id').size().reindex(self.ids, fill_value=0)
        weighted_distance = (x.distance_m * x.huff_probability).groupby(x.res_cluster_id).sum().reindex(self.ids).where(active.gt(0))
        typical_q = x[x.attractiveness_index.gt(0)].groupby('res_cluster_id').potential_demand_at_store.median().reindex(self.ids)
        weighted_m = (x.attractiveness_index * x.huff_probability).groupby(x.res_cluster_id).sum().reindex(self.ids).where(active.gt(0))
        weighted_q = (x.potential_demand_at_store * x.huff_probability).groupby(x.res_cluster_id).sum().reindex(self.ids).where(active.gt(0))
        return x, {'nearest': nearest, 'active': active, 'weighted_distance': weighted_distance, 'typical_q': typical_q,
                   'weighted_m': weighted_m, 'weighted_q': weighted_q}

    def detail(self, origin, mid='22', aggregate='percentile'):
        i = self.origin_index(origin)
        o = self.origins.iloc[i]
        ranking = self.percentiles.iloc[i].sort_values()
        breakdown = [{'mid': c, 'name': self.industries.set_index('shinhan_mid_code').loc[c].shinhan_mid_name,
                      'raw': self.raw.iloc[i][c], 'percentile': ranking[c]} for c in ranking.index]
        basic = {'id': origin, 'gu': o.gu, 'dong': o.representative_dong, 'population': o.population_estimated,
                 'age55plus': o.estimated_age55plus, 'disabled': o.estimated_disabled, 'welfare': o.estimated_welfare,
                 'grid_count': o.grid_count, 'snap_m': o.origin_snap_m, 'breakdown': breakdown}
        if mid == 'all':
            basic.update({'metrics': [], 'reasons': ['전체 업종 종합지수는 업종별 접근성의 분포를 합쳐 비교한 값입니다.',
                         '아래 업종별 백분위에서 특히 낮은 업종을 선택해 공급·거리·경쟁 수요를 확인하세요.'], 'review': any(self.fact[self.fact.res_cluster_id.eq(origin)].accessibility_review_required)})
            return clean(basic)
        with self.lock:
            x, stats = self.od(mid)
            target = x[x.res_cluster_id.eq(origin)]
            active_target = target[target.attractiveness_index.gt(0)]
            metrics = []
            definitions = [('active', '유효 선택 점포', '개소'), ('nearest', '최근접 보행거리 · 양의 매력도', 'm'),
                           ('weighted_m', '선택확률 가중 평균 매력도', '지수'), ('weighted_q', '이용 예상 점포의 경쟁 수요', '명 상당')]
            for key, label, unit in definitions:
                series = stats[key]
                metrics.append({'key': key, 'label': label, 'value': series.iloc[i], 'median': series.median(), 'unit': unit})
            reasons = []
            if active_target.empty:
                reasons.append('보행권 내 양의 매력도를 가진 선택 후보가 없어 계산된 접근성이 0입니다.')
            else:
                if stats['active'].iloc[i] < stats['active'].median():
                    reasons.append('선택 가능한 유효 점포 수가 서울 인구클러스터 중앙값보다 적습니다.')
                if stats['nearest'].iloc[i] > stats['nearest'].median():
                    reasons.append('가장 가까운 후보 점포까지의 보행거리가 서울 중앙값보다 깁니다.')
                if stats['weighted_q'].iloc[i] > stats['weighted_q'].median():
                    reasons.append('선택확률로 가중한 점포의 경쟁 수요가 서울 중앙값보다 큽니다. 접근성은 각 점포의 선택확률과 공급/수요 비율을 함께 반영합니다.')
                if not reasons:
                    reasons.append('단일 변수만으로 낮은 접근성을 설명하기 어렵습니다. 점포별 선택확률과 공급/수요 비율을 함께 확인하세요.')
            coeff = self.coefficients[self.coefficients.origin_gu_code.eq(o.origin_gu_code) & self.coefficients.shinhan_mid_code.eq(mid)]
            f = self.fact[self.fact.res_cluster_id.eq(origin) & self.fact.shinhan_mid_code.eq(mid)].iloc[0]
            top = target.sort_values('accessibility_contribution', ascending=False).head(5)
            basic.update({'metrics': metrics, 'reasons': reasons, 'review': bool(f.accessibility_review_required),
                          'low_q_share': f.low_demand_accessibility_share, 'alpha': coeff.alpha.iloc[0] if len(coeff) else None,
                          'beta': coeff.beta.iloc[0] if len(coeff) else None,
                          'top_stores': top[['shop_id', 'market_id', 'distance_m', 'potential_demand_at_store', 'accessibility_contribution']].to_dict('records')})
        return clean(basic)

    @lru_cache(maxsize=64)
    def candidates(self, origin, mid='22'):
        self.origin_index(origin)
        self.validate_mid(mid)
        if not self.edge_path.is_file():
            raise ValueError('보행거리 원장이 없어 시뮬레이션 후보를 생성할 수 없습니다.')
        x = pd.read_parquet(self.edge_path, columns=['res_cluster_id', 'shop_id', 'distance_m', 'distance_effective_m'], filters=[('res_cluster_id', '==', origin)])
        x = x.merge(self.stores[['shop_id', 'market_id', 'longitude', 'latitude']], on='shop_id', validate='many_to_one')
        x = x[x.market_id.isin(self.market_ids) & x.distance_m.le(1900)].sort_values(['distance_m', 'shop_id'])
        points = x.drop_duplicates('market_id').copy()
        positive = self.stores[self.stores.shinhan_mid_code.eq(mid) & self.stores.attractiveness_index.gt(0)]
        city_default = positive.attractiveness_index.median()
        medians = positive.groupby('market_id').attractiveness_index.median()
        counts = self.stores[self.stores.shinhan_mid_code.eq(mid)].groupby('market_id').size()
        points['default_attractiveness'] = points.market_id.map(medians).fillna(city_default)
        points['attractiveness_basis'] = np.where(points.market_id.isin(medians.index), '상권 내 해당 업종 중앙값', '서울 해당 업종 중앙값')
        points['existing_count'] = points.market_id.map(counts).fillna(0).astype(int)
        return clean(points[['market_id', 'shop_id', 'longitude', 'latitude', 'distance_m', 'default_attractiveness', 'attractiveness_basis', 'existing_count']].to_dict('records'))

    def simulate(self, origin, mid, market, shop, count, attractiveness):
        i = self.origin_index(origin)
        self.validate_mid(mid)
        if isinstance(count, bool) or not isinstance(count, int) or not 0 <= count <= 20:
            raise ValueError('추가 점포 수는 0~20 사이의 정수여야 합니다.')
        if not np.isfinite(attractiveness) or not 0 < attractiveness <= 1e9:
            raise ValueError('신규 점포 매력도는 0 초과 10억 이하의 값이어야 합니다.')
        available = self.candidates(origin, mid)
        candidate = next((c for c in available if c['market_id'] == market and c['shop_id'] == shop), None)
        if candidate is None:
            raise ValueError('선택 거주지에서 보행 1,900m 이내에 연결되는 상권의 후보 지점을 선택하세요.')
        with self.lock:
            x, _ = self.od(mid)
            base_stores = self.stores[self.stores.shinhan_mid_code.eq(mid)].reset_index(drop=True)
            base_sj = pd.Index(base_stores.shop_id).get_indexer(x.shop_id)
            base_oi = self.ids.get_indexer(x.res_cluster_id)
            before, _, _, _, baseline_audit = mh3sfca(base_oi, base_sj, x.distance_effective_m.to_numpy(float),
                x.attractiveness_index.to_numpy(float), x.alpha.to_numpy(float), x.beta.to_numpy(float),
                self.population, base_stores.supply_units.to_numpy(float))
            if not np.allclose(before, self.raw[mid], rtol=1e-9, atol=0):
                raise ValueError('기준 접근성 재계산이 저장 결과와 일치하지 않아 시뮬레이션을 중단했습니다.')
            oi, sj = base_oi, base_sj
            dist = x.distance_effective_m.to_numpy(float)
            m = x.attractiveness_index.to_numpy(float)
            alpha, beta = x.alpha.to_numpy(float), x.beta.to_numpy(float)
            supply = base_stores.supply_units.to_numpy(float)
            if count:
                new = pd.read_parquet(self.edge_path, columns=['res_cluster_id', 'shop_id', 'distance_m', 'distance_effective_m'], filters=[('shop_id', '==', shop)])
                new = new[new.distance_m.le(1900)].copy()
                ni = self.ids.get_indexer(new.res_cluster_id)
                if (ni < 0).any() or len(new) != new.res_cluster_id.nunique():
                    raise ValueError('입점 지점의 OD 인구클러스터 연결이 잘못되었습니다.')
                c = self.coefficients[self.coefficients.shinhan_mid_code.eq(mid)].set_index('origin_gu_code')
                gu = self.origins.iloc[ni].origin_gu_code
                na, nb = gu.map(c.alpha).to_numpy(float), gu.map(c.beta).to_numpy(float)
                if not np.isfinite(na).all() or not np.isfinite(nb).all():
                    raise ValueError('입점 OD에 필요한 출발 자치구×업종 계수가 없습니다.')
                oi = np.concatenate([oi, np.tile(ni, count)])
                sj = np.concatenate([sj, np.repeat(np.arange(len(base_stores), len(base_stores) + count), len(new))])
                dist = np.concatenate([dist, np.tile(new.distance_effective_m.to_numpy(float), count)])
                m = np.concatenate([m, np.full(len(new) * count, attractiveness)])
                alpha = np.concatenate([alpha, np.tile(na, count)])
                beta = np.concatenate([beta, np.tile(nb, count)])
                supply = np.concatenate([supply, np.ones(count)])
            after, q, covered, review_share, audit = mh3sfca(oi, sj, dist, m, alpha, beta, self.population, supply)
            if audit['probability_max_error'] > 1e-10 or abs(audit['demand_conservation_error']) > 1e-5:
                raise ValueError('확률 또는 수요 보존 검증을 통과하지 못했습니다.')
            delta = after - before
            # Scores span many orders of magnitude across origin-specific beta.
            # An absolute 1e-12 cutoff would erase real changes in low-score regions.
            changed = ~np.isclose(after, before, rtol=1e-8, atol=0)
            improved, declined = changed & (delta > 0), changed & (delta < 0)
            recovered = (before == 0) & (after > 0)
            threshold = lower_decile(before, self.population)[1]
            selected_value = before[i]
            return clean({'origin': origin, 'mid': mid, 'market_id': market, 'count': count,
                'candidate': candidate, 'attractiveness': attractiveness, 'before': selected_value,
                'after': after[i], 'delta': delta[i], 'percent_change': delta[i] / selected_value * 100 if selected_value != 0 else None,
                'before_percentile': self.percentiles[mid].iloc[i],
                'after_percentile_fixed_baseline': ((before < after[i]).sum() + ((before == after[i]).sum() + 1) / 2) / len(before) * 100 if (before == after[i]).any() else (before < after[i]).sum() / len(before) * 100,
                'improved_population': self.population[improved].sum(), 'declined_population': self.population[declined].sum(),
                'improved_vulnerable_population': improved_vulnerable_population(self.origins, improved),
                'recovered_population': self.population[recovered].sum(), 'improved_clusters': int(improved.sum()),
                'declined_clusters': int(declined.sum()), 'fixed_threshold': threshold,
                'new_store_demands': q[len(base_stores):].tolist(), 'audit': audit, 'baseline_audit': baseline_audit,
                'review': bool(review_share[i] > 0.5),
                'records': [{'id': self.ids[j], 'lon': self.origins.longitude.iloc[j], 'lat': self.origins.latitude.iloc[j],
                             'before': before[j], 'after': after[j], 'delta': delta[j],
                             'state': 'improved' if improved[j] else 'declined' if declined[j] else 'unchanged'} for j in range(len(self.ids))]})

    def geography(self):
        supplied_cache = os.environ.get('DASHBOARD_GEOGRAPHY')
        cache = Path(supplied_cache) if supplied_cache else ROOT / 'cache/geography.json'
        if cache.is_file():
            return json.loads(cache.read_text(encoding='utf-8'))
        if supplied_cache:
            raise RuntimeError('DASHBOARD_GEOGRAPHY 경로에 지도 경계 JSON이 없습니다.')
        import geopandas as gpd
        from shapely.geometry import mapping, shape
        boundary = WORKSPACE / '서울시_인구배분/analysis_table/data/input/raw/spatial/boundary'
        g = gpd.read_file(boundary / 'BND_ADM_DONG_PG.shp', encoding='cp949')
        g = g[g.ADM_CD.astype(str).str.startswith('11')].copy()
        codes = pd.read_excel(boundary / 'BND_ADM_DONG_PG_geocode.xlsx', header=1, dtype=str)
        codes.columns = codes.columns.str.strip()
        codes['ADM_CD'] = codes['시도코드'].str.zfill(2) + codes['시군구코드'].str.zfill(3) + codes['읍면동코드'].str.zfill(3)
        g = g.merge(codes[['ADM_CD', '시군구명칭']].drop_duplicates('ADM_CD'), on='ADM_CD', how='left')
        if g['시군구명칭'].isna().any():
            raise RuntimeError('자치구 경계 이름 연결 누락')
        districts = g.dissolve(by='시군구명칭').to_crs(4326)
        district_features = []
        for name, row in districts.iterrows():
            geom = row.geometry.simplify(0.00015, preserve_topology=True)
            point = geom.representative_point()
            district_features.append({'type': 'Feature', 'properties': {'name': name, 'label': [point.y, point.x]}, 'geometry': mapping(geom)})
        market_features = []
        for f in self.market_doc['features']:
            p = f['properties']
            geom = shape(f['geometry']).simplify(0.00002, preserve_topology=True)
            point = geom.representative_point()
            market_features.append({'type': 'Feature', 'properties': {'id': str(p['final_cluster_id']), 'count': p.get('shop_count', 0), 'label': [point.y, point.x]}, 'geometry': mapping(geom)})
        result = {'districts': {'type': 'FeatureCollection', 'features': district_features},
                  'markets': {'type': 'FeatureCollection', 'features': market_features}}
        cache.parent.mkdir(exist_ok=True)
        cache.write_text(json.dumps(clean(result), ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        return result
