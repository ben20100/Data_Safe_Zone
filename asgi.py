"""Deployment entry point. Static UI and analysis API share one origin."""
from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from engine import Engine, ROOT, clean

logger = logging.getLogger('dashboard')


class Scenario(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)
    origin: str
    mid: str
    market: str
    shop: str
    count: StrictInt = Field(ge=0, le=20)
    attractiveness: float = Field(gt=0, le=1e9)


def origin_allowed(origin, request_origin, public_origin):
    return not origin or origin in {request_origin.rstrip('/'), public_origin}


def create_app(engine_factory=Engine):
    public_origin = os.environ.get('DASHBOARD_PUBLIC_ORIGIN', '').rstrip('/')
    if public_origin:
        parsed = urlsplit(public_origin)
        if parsed.scheme not in ('http', 'https') or not parsed.netloc or parsed.path or parsed.query or parsed.fragment:
            raise ValueError('DASHBOARD_PUBLIC_ORIGIN에는 경로 없는 http(s) origin을 지정하세요.')

    @asynccontextmanager
    async def lifespan(app):
        engine = engine_factory()
        app.state.geography = engine.geography()
        app.state.engine = engine
        yield

    app = FastAPI(title='서울 생활서비스 접근성', lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.exception_handler(ValueError)
    async def invalid_input(request, exc):
        return JSONResponse({'error': str(exc)}, status_code=400)

    @app.exception_handler(Exception)
    async def failed_request(request, exc):
        logger.error('Analysis request failed', exc_info=(type(exc), exc, exc.__traceback__))
        return JSONResponse({'error': '분석을 완료하지 못했습니다. 서버 기록을 확인하세요.'}, status_code=500)

    @app.get('/api/health')
    def health(request: Request):
        return {'status': 'ready', 'baseline': request.app.state.engine.manifest['run_id']}

    @app.get('/api/meta')
    def metadata(request: Request):
        return JSONResponse(clean(request.app.state.engine.metadata()))

    @app.get('/api/geography')
    def geography(request: Request):
        return JSONResponse(clean(request.app.state.geography))

    @app.get('/api/category')
    def category(request: Request, mid: str = '22', aggregate: str = 'percentile'):
        return JSONResponse(clean(request.app.state.engine.category(mid, aggregate)))

    @app.get('/api/detail')
    def detail(request: Request, origin: str, mid: str = '22', aggregate: str = 'percentile'):
        return JSONResponse(clean(request.app.state.engine.detail(origin, mid, aggregate)))

    @app.get('/api/candidates')
    def candidates(request: Request, origin: str, mid: str = '22'):
        return JSONResponse(clean(request.app.state.engine.candidates(origin, mid)))

    @app.post('/api/simulate')
    def simulate(request: Request, body: Scenario):
        actual_origin = f'{request.url.scheme}://{request.headers.get("host", "")}'
        if not origin_allowed(request.headers.get('origin'), actual_origin, public_origin):
            return JSONResponse({'error': '다른 출처의 요청은 허용하지 않습니다.'}, status_code=403)
        return JSONResponse(clean(request.app.state.engine.simulate(body.origin, body.mid, body.market, body.shop, body.count, body.attractiveness)))

    app.mount('/', StaticFiles(directory=str(ROOT / 'dist'), html=True), name='dashboard')
    return app


app = create_app()
