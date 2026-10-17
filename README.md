# 서울 생활서비스 접근성 대시보드

서울 인구클러스터의 업종별 하위 10% 접근성 조회, 설명 변수 비교, 신규 입점 시뮬레이션을 제공한다. 상단 메뉴는 **취약권역 지도 · 시뮬레이션 · 분석 안내**로 구성한다.

이 저장소는 **배포 코드**다. 실제 분석 데이터와 로그는 Git에 포함하지 않는다. GitHub에 코드를 올리는 것만으로 웹사이트가 공개되지는 않으며, Python 실행 환경과 데이터가 있는 서버에 연결해야 한다.

## 실행 환경

- Python 3.12
- 설치: `pip install -r requirements.txt`
- 시작: `python start.py`
- 상태 확인: `/api/health`
- 같은 서버에서 정적 화면과 `/api/*` 분석 API를 함께 제공한다. 정적 전용 호스팅에는 맞지 않는다.

배포 서버에서 아래 환경변수를 지정한다. `.env.example`은 값의 예시이며 프로그램이 `.env` 파일을 자동으로 읽지는 않는다.

| 변수 | 의미 |
| --- | --- |
| `PORT` | 배포 서비스가 부여한 포트. 기본 8765 |
| `DASHBOARD_HOST` | 서버 수신 주소. 컨테이너는 0.0.0.0, 일반 실행은 127.0.0.1 |
| `DASHBOARD_DATA_DIR` | 완료된 MH3SFCA 기준 산출물 폴더 |
| `DASHBOARD_EDGES` | 기존 `distance_edges.parquet` 절대경로 |
| `DASHBOARD_GEOGRAPHY` | 화면용 `geography.json` 절대경로 |
| `DASHBOARD_PUBLIC_ORIGIN` | 배포 후 브라우저 origin. 예: `https://dashboard.example.com` (경로 제외). HTTPS 프록시 뒤에서 시뮬레이션 POST가 허용되도록 설정 |

기존 로컬 폴더 구조에서는 데이터 환경변수를 생략하면 상위 폴더의 `MH3SFCA_작성본/outputs`에서 가장 최근 완료 결과를 찾는다. 배포 시에는 환경변수를 명시한다. 원본 manifest에 남은 Windows 경로는 배포 서버에서 유효하지 않으므로 `DASHBOARD_EDGES`를 반드시 지정한다.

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
- 전체 업종은 업종별 접근성 백분위 합산이 기본이다. 척도가 다른 원점수 합산은 참고 모드로 제공한다. 26개 업종이 모두 유효해야 종합에 포함하며 결측은 0으로 바꾸지 않는다.
- 설명 패널은 유효 점포 수, 보행거리, 후보점포 잠재수요를 서울 중앙값과 비교한다. 인과 기여율을 만들지 않는다.
- 신규 점포는 도달 가능한 상권 안의 실제 점포 위치 중 선택 거주지에서 가장 가까운 지점을 기준점으로 쓴다. 원래 점포는 유지한다. 추가 점포는 같은 위치·같은 매력도, 점포당 공급 1을 가정한다.
- 해당 업종의 기존·신규 점포 선택확률과 배분수요를 전부 다시 계산한다. 인구와 학습 계수는 고정한다. 원점수는 마지막 거리감쇠 × 공급/수요 비율의 합이다.
- 개선·감소 인구는 선택 업종, 서울 전체의 고정된 거주지 집합을 사용한다. 무접근 해소 인구는 개선 인구의 부분집합이다. 변화 판정은 상대 오차 1e-8, 절대 문턱 0이다.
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
