"""Meaningful math and integration checks; run with the project Python environment."""
import json
import unittest
from unittest.mock import patch
from pathlib import Path

import numpy as np
import pandas as pd

from engine import Engine, ROOT, lower_decile, mh3sfca, improved_vulnerable_population


class MathTests(unittest.TestCase):
    def test_improved_vulnerable_population(self):
        origins = pd.DataFrame({'estimated_age55plus': [20.5, 90., 4.5],
                                'estimated_disabled': [3., 10., 2.],
                                'estimated_welfare': [6., 30., 1.]})
        self.assertEqual(improved_vulnerable_population(origins, [True, False, True]),
                         {'age55plus': 25., 'disabled': 5., 'welfare': 7.})
        self.assertEqual(improved_vulnerable_population(origins, [False] * 3),
                         {'age55plus': 0., 'disabled': 0., 'welfare': 0.})
        origins.loc[0, 'estimated_disabled'] = np.nan
        self.assertIsNone(improved_vulnerable_population(origins, [True, False, True])['disabled'])

    def test_matches_independent_direct_formula(self):
        # Two origins and two stores. Reference computes each p, Q and A directly.
        distance = np.array([[100., 300.], [200., 100.]])
        attractiveness = np.array([2., 1.])
        pop = np.array([100., 200.])
        utility = attractiveness[None, :] / distance
        probability = utility / utility.sum(axis=1, keepdims=True)
        demand = (pop[:, None] * probability).sum(axis=0)
        expected = (probability / demand[None, :]).sum(axis=1)
        a, q, covered, _, audit = mh3sfca(np.array([0, 0, 1, 1]), np.array([0, 1, 0, 1]),
            distance.ravel(), np.tile(attractiveness, 2), np.ones(4), np.ones(4), pop, np.ones(2))
        np.testing.assert_allclose(a, expected, rtol=1e-13)
        np.testing.assert_allclose(q, demand, rtol=1e-13)
        self.assertTrue(covered.all())
        self.assertLess(audit['probability_max_error'], 1e-12)

    def test_duplicate_new_stores_keep_separate_supply_and_demand(self):
        # v3: one origin with n identical stores => Q_j=P/n and A=n/P.
        for count in (1, 3, 5):
            a, q, _, _, _ = mh3sfca(np.zeros(count, int), np.arange(count), np.full(count, 100.),
                np.ones(count), np.ones(count), np.ones(count), np.array([120.]), np.ones(count))
            np.testing.assert_allclose(q, np.full(count, 120 / count))
            self.assertAlmostEqual(a[0], count / 120)

    def test_no_active_choice_keeps_zero_and_no_nan(self):
        a, q, covered, _, _ = mh3sfca(np.array([0]), np.array([0]), np.array([100.]), np.zeros(1),
            np.ones(1), np.ones(1), np.array([10., 20.]), np.ones(1))
        np.testing.assert_array_equal(a, [0., 0.])
        self.assertFalse(covered.any())
        self.assertEqual(q[0], 0)

    def test_decile_includes_boundary_ties_excludes_missing_and_zero_population(self):
        values = np.array([0., 0., 0., 1., 2., 3., 4., 5., 6., 7., np.nan, -1.])
        selected, threshold, valid = lower_decile(values, np.array([1.] * 11 + [0.]))
        self.assertEqual(threshold, 0)
        self.assertEqual(int(selected.sum()), 3)
        self.assertFalse(selected[-1])
        self.assertFalse(valid[-2])

    def test_legacy_baseline_is_rejected_before_loading_tables(self):
        legacy = json.dumps({'status': 'complete', 'config': {'method': 'project_adapted_MH3SFCA_v1'}})
        with patch.object(Path, 'read_text', return_value=legacy):
            with self.assertRaisesRegex(RuntimeError, 'v3'):
                Engine('legacy-fixture')


class RealDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = Engine()
        cls.report = {'baseline': cls.engine.manifest['run_id'], 'checks': [], 'simulations': []}

    def test_all_industry_baselines_reproduce_saved_accessibility(self):
        e = self.engine
        for mid in e.raw.columns:
            with self.subTest(mid=mid):
                x, _ = e.od(mid)
                st = e.stores[e.stores.shinhan_mid_code.eq(mid)].reset_index(drop=True)
                a, q, _, _, audit = mh3sfca(e.ids.get_indexer(x.res_cluster_id), pd.Index(st.shop_id).get_indexer(x.shop_id),
                    x.distance_effective_m.to_numpy(float), x.attractiveness_index.to_numpy(float),
                    x.alpha.to_numpy(float), x.beta.to_numpy(float), e.population, st.supply_units.to_numpy(float))
                np.testing.assert_allclose(a, e.raw[mid], rtol=1e-9, atol=0)
                self.assertLess(audit['probability_max_error'], 1e-10)
                self.assertLess(abs(audit['demand_conservation_error']), 1e-5)
                self.assertAlmostEqual(float((a * e.population).sum()), float(st.supply_units.to_numpy()[q > 0].sum()), places=6)
                self.report['checks'].append({'mid': mid, 'reproduced': True, **audit})

    def test_categories_and_aggregate_use_real_quantile(self):
        e = self.engine
        for mid, mode in [('22', 'percentile'), ('65', 'percentile'), ('all', 'percentile'), ('all', 'raw')]:
            result = e.category(mid, mode)
            expected = (e.percentiles if mode == 'percentile' else e.raw).sum(axis=1).to_numpy() if mid == 'all' else e.raw[mid].to_numpy()
            threshold = np.quantile(expected[e.population > 0], .1)
            self.assertEqual(result['threshold'], threshold)
            self.assertEqual(result['weak_count'], int(((expected <= threshold) & (e.population > 0)).sum()))
            self.assertEqual(result['weak_population'], sum(r['population'] for r in result['records'] if r['weak']))

    def test_real_simulation_zero_and_multiple_new_stores(self):
        e = self.engine
        origin = str(e.ids[0])
        for mid in ('22', '37'):
            candidates = e.candidates(origin, mid)
            self.assertTrue(candidates)
            c = candidates[0]
            self.assertLessEqual(c['distance_m'], 1900)
            for count in (0, 1, 3):
                result = e.simulate(origin, mid, c['market_id'], c['shop_id'], count, c['default_attractiveness'])
                self.assertEqual(len(result['records']), len(e.ids))
                self.assertEqual(len(result['new_store_demands']), count)
                improved = np.array([r['state'] == 'improved' for r in result['records']])
                for key, column in [('age55plus', 'estimated_age55plus'), ('disabled', 'estimated_disabled'), ('welfare', 'estimated_welfare')]:
                    self.assertAlmostEqual(result['improved_vulnerable_population'][key], float(e.origins.loc[improved, column].sum()))
                self.assertLess(result['audit']['probability_max_error'], 1e-10)
                self.assertLess(abs(result['audit']['demand_conservation_error']), 1e-5)
                if count == 0:
                    self.assertEqual(result['before'], result['after'])
                    self.assertEqual(result['improved_population'], 0)
                    self.assertEqual(result['declined_population'], 0)
                if count:
                    np.testing.assert_allclose(result['new_store_demands'], [result['new_store_demands'][0]] * count)
                self.report['simulations'].append({k: v for k, v in result.items() if k not in ('records', 'candidate')})

    def test_rejects_invalid_simulation(self):
        e = self.engine
        for count in (-1, 21, 1.5, True):
            with self.assertRaises(ValueError):
                e.simulate(e.ids[0], '22', 'invalid', 'invalid', count, 1.)
        with self.assertRaises(ValueError):
            e.simulate(e.ids[0], '22', 'invalid', 'invalid', 1, 1.)
        with self.assertRaises(ValueError):
            e.simulate(e.ids[0], '22', 'invalid', 'invalid', 1, float('nan'))

    def test_zero_scenario_percentile_and_actual_v3_decline(self):
        e = self.engine
        origin = 'split_twice_keep35_구로구_0004'
        c = e.candidates(origin, '22')[0]
        zero = e.simulate(origin, '22', c['market_id'], c['shop_id'], 0, c['default_attractiveness'])
        self.assertAlmostEqual(zero['before_percentile'], zero['after_percentile_fixed_baseline'])
        result = e.simulate(origin, '22', c['market_id'], c['shop_id'], 3, c['default_attractiveness'])
        # Unlike v1, this v3 scenario reduces the chosen origin's share of supply.
        self.assertLess(result['after'], result['before'])
        selected = next(r for r in result['records'] if r['id'] == origin)
        self.assertEqual(selected['state'], 'declined')
        self.assertGreaterEqual(result['declined_population'], e.population[e.origin_index(origin)])
        self.assertLess(abs(result['audit']['supply_conservation_error']), 1e-6)

    @classmethod
    def tearDownClass(cls):
        (ROOT / 'verification.json').write_text(json.dumps(cls.report, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__':
    unittest.main(verbosity=2)
