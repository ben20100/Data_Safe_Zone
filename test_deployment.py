import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from asgi import create_app
from engine import Engine


class FakeEngine:
    manifest = {'run_id': 'test-baseline'}

    def geography(self):
        return {'districts': {'type': 'FeatureCollection', 'features': []}, 'markets': {'type': 'FeatureCollection', 'features': []}}

    def metadata(self):
        return {'origin_count': 2}

    def category(self, mid, aggregate):
        if mid == 'invalid':
            raise ValueError('분석 대상 업종이 아닙니다.')
        return {'mid': mid, 'aggregate': aggregate, 'records': []}

    def detail(self, origin, mid, aggregate):
        return {'id': origin, 'mid': mid, 'aggregate': aggregate}

    def candidates(self, origin, mid):
        return [{'market_id': 'K00001', 'shop_id': 'ref-point'}]

    def simulate(self, origin, mid, market, shop, count, attractiveness):
        return {'origin': origin, 'mid': mid, 'market_id': market, 'shop': shop, 'count': count, 'attractiveness': attractiveness}


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {'DASHBOARD_PUBLIC_ORIGIN': 'https://dashboard.example.com'})
        self.environment.start()
        self.client = TestClient(create_app(FakeEngine))
        self.client.__enter__()
        self.body = {'origin': 'origin-1', 'mid': '22', 'market': 'K00001', 'shop': 'ref-point', 'count': 3, 'attractiveness': 10}

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.environment.stop()

    def test_health_and_static_ui(self):
        self.assertEqual(self.client.get('/api/health').json(), {'status': 'ready', 'baseline': 'test-baseline'})
        page = self.client.get('/')
        self.assertEqual(page.status_code, 200)
        self.assertIn('시뮬레이션', page.text)
        self.assertEqual(self.client.get('/engine.py').status_code, 404)

    def test_routes_keep_category_and_origin_parameters(self):
        self.assertEqual(self.client.get('/api/category?mid=all&aggregate=raw').json(), {'mid': 'all', 'aggregate': 'raw', 'records': []})
        self.assertEqual(self.client.get('/api/detail?origin=origin-1&mid=37').json()['mid'], '37')
        self.assertEqual(self.client.get('/api/candidates?origin=origin-1').json()[0]['market_id'], 'K00001')
        self.assertEqual(self.client.get('/api/category?mid=invalid').status_code, 400)

    def test_same_origin_and_configured_https_origin_are_allowed(self):
        for origin in ['http://testserver', 'https://dashboard.example.com']:
            response = self.client.post('/api/simulate', json=self.body, headers={'Origin': origin})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['count'], 3)

    def test_unrelated_origin_is_rejected(self):
        response = self.client.post('/api/simulate', json=self.body, headers={'Origin': 'https://unrelated.example'})
        self.assertEqual(response.status_code, 403)

    def test_invalid_store_counts_and_attractiveness_are_rejected(self):
        for count in [-1, 21, 1.5, True, '3']:
            with self.subTest(count=count):
                self.assertEqual(self.client.post('/api/simulate', json={**self.body, 'count': count}).status_code, 422)
        for attractiveness in [0, -1, 1e10, 'NaN']:
            with self.subTest(attractiveness=attractiveness):
                self.assertEqual(self.client.post('/api/simulate', json={**self.body, 'attractiveness': attractiveness}).status_code, 422)


@unittest.skipUnless(os.environ.get('DASHBOARD_TEST_REAL') == '1', '실제 분석 데이터 연결 시 별도 실행')
class RealDeploymentTests(unittest.TestCase):
    def test_real_api_reads_baseline_and_runs_scenario(self):
        with TestClient(create_app(Engine)) as client:
            self.assertEqual(client.get('/api/health').status_code, 200)
            meta = client.get('/api/meta').json()
            category = client.get('/api/category?mid=22').json()
            self.assertEqual(len(category['records']), meta['origin_count'])
            origin = category['records'][0]['id']
            candidates = client.get('/api/candidates', params={'origin': origin, 'mid': '22'}).json()
            self.assertTrue(candidates)
            candidate = candidates[0]
            result = client.post('/api/simulate', json={'origin': origin, 'mid': '22', 'market': candidate['market_id'],
                'shop': candidate['shop_id'], 'count': 1, 'attractiveness': candidate['default_attractiveness']})
            self.assertEqual(result.status_code, 200)
            self.assertEqual(len(result.json()['new_store_demands']), 1)
            self.assertLess(result.json()['audit']['probability_max_error'], 1e-10)


if __name__ == '__main__':
    unittest.main(verbosity=2)
