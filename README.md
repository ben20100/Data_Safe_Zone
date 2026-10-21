# 서울 생활서비스 접근성 대시보드

## GitHub Pages 배포

**사이트:** https://ben20100.github.io/Data_Safe_Zone/

현재 배포 대상은 `main` 브랜치의 `/docs` 폴더다. GitHub Settings → Pages에서 이 소스를 선택한다. 별도 Python 서버나 유료 호스팅은 필요 없다. 정적 지도·설명 자료를 읽고, 입점 시뮬레이션은 Web Worker에서 같은 선택확률·수요·접근성 식으로 직접 계산한다.

`docs/data`에는 실제 분석 결과를 웹 표시와 브라우저 계산에 필요한 형태로 변환·압축한 파일이 들어 있다. Pages는 공개 사이트이므로 이 정적 파일도 사이트에서 다운로드할 수 있다. 원본 Parquet과 개인 PC 경로, 로그, 인증값은 포함하지 않는다.

현재 자료는 최신 탐색 HTML과 같은 v3 실행 20261016_020628_847053에서 생성했다. 내보낼 때 HTML에 내장된 60,242개 접근성 원점수를 전수 대조하고 v1·v2 산출물 연결은 거부한다. 분석 자료 갱신 시 원본 자료를 가진 PC에서 `python export_pages.py`를 실행한 뒤 `docs/` 변경 사항을 함께 커밋한다. `node test_pages.cjs`로 Python 기준과 JavaScript의 26개 업종 및 실제 시나리오 결과를 비교한다. 검증용 기준 결과는 `cache/`에만 생성하며 배포하지 않는다.

화면 코드만 바꾼 경우 `dist/` 수정 후 생성 절차를 다시 실행한다. Pages 전용 연결부는 `pages-client.js`, 계산기는 `simulation-worker.js`다. 압축 데이터 해제를 지원하는 최신 Chrome·Edge·Safari가 필요하다. 처음 시뮬레이션할 때는 선택 업종의 계산 자료를 다운로드하므로 네트워크 상태에 따라 시간이 걸릴 수 있다.

로컬 정적 확인: `python -m http.server 8767 --bind 127.0.0.1 --directory docs`

아래는 선택적으로 사용할 수 있는 기존 Python 서버 배포 방식이다.

서울 인구클러스터의 업종별 하위 10% 접근성 조회, 설명 변수 비교, 신규 입점 시뮬레이션을 제공한다. 상단 메뉴는 **취약권역 지도 · 시뮬레이션 · 분석 안내**로 구성한다.

Python 서버 방식에서는 원본 분석 데이터와 로그를 별도로 관리한다. GitHub Pages 방식은 위의 `/docs` 정적 자료와 브라우저 계산기를 사용한다.

## 실행 환경

- Python 3.12
- 설치: `pip install -r requirements.txt`
- 시작: `python start.py`
- 상태 확인: `/api/health`
- 같은 서버에서 정적 화면과 `/api/*` 분석 API를 함께 제공한다. 정적 전용 호스팅에는 맞지 않는다.

배포 서버에서 아래 환경변수를 지정한다. `.env.example`은 값의 예시이며 프로그램이 `.env` 파일을 자동으로 읽지는 않는다. `DASHBOARD_DATA_DIR`에는 manifest.config.method가 huff_supply_allocation_v3인 완료 실행을 지정해야 한다.

| 변수 | 의미 |
| --- | --- |
| `PORT` | 배포 서비스가 부여한 포트. 기본 8765 |
| `DASHBOARD_HOST` | 서버 수신 주소. 컨테이너는 0.0.0.0, 일반 실행은 127.0.0.1 |
| `DASHBOARD_DATA_DIR` | 완료된 MH3SFCA 기준 산출물 폴더 |
| `DASHBOARD_EDGES` | 기존 `distance_edges.parquet` 절대경로 |
| `DASHBOARD_GEOGRAPHY` | 화면용 `geography.json` 절대경로 |
| `DASHBOARD_PUBLIC_ORIGIN` | 배포 후 브라우저 origin. 예: `https://dashboard.example.com` (경로 제외). HTTPS 프록시 뒤에서 시뮬레이션 POST가 허용되도록 설정 |

기존 로컬 폴더 구조에서는 데이터 환경변수를 생략하면 상위 폴더의 `MH3SFCA_작성본/outputs`에서 가장 최근 v3 완료 결과를 찾는다. 배포 시에는 환경변수를 명시한다. 원본 manifest에 남은 Windows 경로는 배포 서버에서 유효하지 않으므로 `DASHBOARD_EDGES`를 반드시 지정한다.

## 데이터 배치

서버 디스크 또는 읽기 전용 볼륨에 다음 구조로 배치한다.

```text
/data/
  baseline/
    manifest.json
    dim_origin.parquet
    dim_store.parquet
    dim_industry.csv
    dim_market.geojson
    fact_origin_industry.parquet
    fact_market_industry.csv
    audit_coefficient_join.csv
    od_contributions/
      industry_22.parquet
      ... (분석 대상 26개 업종)
  distance_edges.parquet
  geography.json
```

`baseline`은 기준 실행의 산출물이다. `geography.json`은 기존 로컬 대시보드의 `cache/geography.json` 파일이다. 실제 상권 경계와 인구클러스터 자료이므로 데이터와 함께 별도로 관리한다. 데이터 파일은 `dist/`에 넣지 않는다. 서버 시작 때 파일이 존재하고 기준 manifest.status가 complete여야 한다.

## Docker 배포

저장소 루트의 `Dockerfile`을 빌드하는 서비스에 저장소를 연결한다. 서비스가 제공하는 환경변수에 위 경로를 등록하고 데이터를 볼륨에 배치한다. 시작 명령은 Dockerfile에 포함돼 있다.

로컬 Docker 예시 (Linux 쉘):

```sh
docker build -t seoul-accessibility .
docker run --rm -p 8765:8765 \
  -v /absolute/path/to/dashboard-data:/data:ro \
  -e DASHBOARD_DATA_DIR=/data/baseline \
  -e DASHBOARD_EDGES=/data/distance_edges.parquet \
  -e DASHBOARD_GEOGRAPHY=/data/geography.json \
  seoul-accessibility
```

컨테이너는 일반 사용자로 실행한다. 작업자 프로세스는 메모리에 분석 데이터를 중복 적재하지 않도록 1개로 시작한다. 동시에 들어온 시뮬레이션은 계산 잠금으로 순서대로 처리한다. 실제 메모리와 응답시간은 데이터와 동시 사용량을 기준으로 점검해야 한다.

이 앱에는 사용자 로그인 기능이 없다. 팀 전용 배포는 배포 서비스 또는 접근 프록시에서 인증을 설정한다.

## 선정 기준과 시뮬레이션

- 추정인구가 양수이고 지수가 유효한 서울 인구클러스터의 10백분위 이하를 선택한다. 경계 동점을 모두 포함하므로 개수 비율이 10%보다 클 수 있다. 인구수의 하위 10%를 뜻하지 않는다.
- 전체 업종은 업종별 접근성 백분위 합산이 기본이다. v3 원점수는 동일한 공급 배분 단위지만 업종별 공급 규모의 영향이 달라 원점수 합산과 백분위 합산을 구분한다. 26개 업종이 모두 유효해야 종합에 포함하며 결측은 0으로 바꾸지 않는다.
- 설명 패널은 기존 HTML과 동일하게 유효 점포 수, 양의 매력도 점포 최근접 보행거리, Σ(H×M) 가중 매력도와 Σ(H×Q) 가중 경쟁 수요를 서울 중앙값과 비교한다. 인과 기여율을 만들지 않는다.
- 신규 점포는 도달 가능한 상권 안의 실제 점포 위치 중 선택 거주지에서 가장 가까운 지점을 기준점으로 쓴다. 원래 점포는 유지한다. 추가 점포는 같은 위치·같은 매력도, 점포당 공급 1을 가정한다.
- 해당 업종의 기존·신규 점포 선택확률과 배분수요를 전부 다시 계산한다. 인구와 학습 계수는 고정한다. 주 접근성은 Σ(Huff 선택확률 × 공급/수요 비율)이며 마지막 거리 가중치를 다시 곱하지 않는다. 전체 인구 가중 합이 활성 공급 총량과 같아지는지도 검증한다.
- 개선·감소 인구는 선택 업종, 서울 전체의 고정된 거주지 집합을 사용한다. 무접근 해소 인구는 개선 인구의 부분집합이다. 변화 판정은 상대 오차 1e-8, 절대 문턱 0이다.
- 접근성이 개선된 취약계층은 선택 업종에서 개선으로 판정된 서울 전체 클러스터의 55세 이상·장애인·복지 대상 추정인구를 각각 합산한다. 집단 간 중복이 있어 총합은 제공하지 않으며, 실제 방문 증가 인원을 뜻하지 않는다. 개선 지역에 해당 집단의 추정치가 누락되면 자료 없음으로 표시한다.
- 잠재수요는 실측 방문·매출이 아니다. 낮은 점포 잠재수요에 따른 원점수 민감도 표시를 유지한다.

## 검증

```sh
pip install -r requirements-dev.txt
python -m unittest test_deployment -v
python test_engine.py
```

`test_deployment.py`는 실제 데이터 없이 HTTP 라우팅과 HTTPS origin 처리, 입력 검증을 확인한다. `test_engine.py`는 기준 데이터가 있어야 하며 독립 수식, 26개 업종 기준 접근성 재현, 실제 0·1·3개 입점, 작은 원점수의 개선 판정을 검증한다.

기존 개발용 `server.py`도 보관했지만 배포에서는 `python start.py`를 사용한다.

지도: [Leaflet 1.9.4 공식 문서](https://leafletjs.com/reference.html). 라이선스는 `dist/vendor/LEAFLET-LICENSE.txt`에 포함한다. 경계·클러스터 지도는 로컬 자료로 표시하며 온라인 도로 배경지도는 선택사항이다.
