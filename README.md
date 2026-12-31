# MIDI → TAB 악보 PDF 변환 웹서비스

MIDI 파일(`.mid`, `.midi`)을 업로드하면 **베이스 4현** 또는 **기타 6현**(**E Standard** 기본, **Drop D** 지원)에 맞춰 자연스러운 운지(현·프렛)를 계산하고, **오선보 + TAB 악보가 함께 조판된 실제 출판 품질의 PDF**를 생성해 주는 웹서비스입니다.

## 주요 기능

- **악기 선택**: 베이스 4현 / 기타 6현
- **튜닝 선택**:
  - **E Standard (기본)**: 베이스 `E1 A1 D2 G2` / 기타 `E2 A2 D3 G3 B3 E4`
  - **Eb Standard (반음 다운)**: 베이스 `Eb1 Ab1 Db2 Gb2` / 기타 `Eb2 Ab2 Db3 Gb3 Bb3 Eb4`
  - **Drop D**: 베이스 `D1 A1 D2 G2` / 기타 `D2 A2 D3 G3 B3 E4` (최저음현 1음 하향, 트랙 음역 자동 감지 및 원핑거 파워코드 운지 최적화 포함)
- **오선보 + TAB 동시 출력**: LilyPond 조판 엔진을 이용해 실제 출판 악보 형태의 PDF 생성
- **자연스러운 운지 최적화**: Viterbi 동적계획법(DP)으로 손 이동 거리, 프렛 높이, 코드 스팬, 개방현 활용도를 종합 평가해 현/프렛 배정
- **트랙 분석 및 자동 보정**: 멀티트랙 MIDI에서 트랙별 음역·악기군 분석 및 추천, 드럼 트랙(채널 10) 자동 제외, 악기 음역 밖 음표 옥타브 자동 보정
- **웹 미리보기 및 원클릭 샘플**: 브라우저 내 실시간 PDF 미리보기, 다운로드, 샘플 MIDI 3종 즉시 체험 지원

## GitHub 서버에서 바로 사용하기

1. **GitHub Pages (상시 동작 웹 서비스)**
   - 로컬 포트 점유 없이 브라우저에서 즉시 MIDI 업로드 → 오선보 + TAB PDF 변환/다운로드가 가능합니다 (`static-engine.js` 내장 엔진 동작).
   - 주소: **https://ssaco.github.io/midi-tab-generator/**
2. **GitHub Codespaces (클라우드 FastAPI + LilyPond 서버)**
   - 저장소 상단의 `Code` → `Codespaces` → `Create codespace on main`을 누르면 GitHub 클라우드 컨테이너에서 Python + LilyPond 서버가 자동 구동됩니다.

## 실행 방법 (로컬 필요 시 — 기본 포트 8765)

기존 로컬 서비스(8000번 포트 등)와 충돌하지 않도록 기본 포트를 `8765`로 설정해 두었습니다.

```bash
./run.sh
```

실행 후 브라우저에서 **http://127.0.0.1:8765** 에 접속합니다. (포트 변경 시 `PORT=9000 ./run.sh`)

## 테스트 실행

```bash
.venv/bin/pytest -v
```

## Docker로 실행

```bash
docker build -t tab-generator .
docker run --rm -p 8000:8000 tab-generator
```

## 프로젝트 구조

```text
.
├── backend/
│   └── app/
│       ├── main.py              # FastAPI 엔드포인트 및 정적 파일 서빙
│       ├── storage.py           # 업로드 파일 및 비동기 변환 작업 관리
│       ├── core/
│       │   ├── instruments.py   # 베이스 4현 / 기타 6현 및 E Standard 튜닝 정의
│       │   ├── midi_parser.py   # MIDI 파싱, 트랙 분리, 악기 자동 추천
│       │   ├── quantizer.py     # 박자 그리드 스냅(1/8, 1/16, 1/32) 및 코드 묶기
│       │   ├── range_fitter.py  # 악기 가용 음역 맞춤 및 옥타브 보정
│       │   ├── fingering.py     # Viterbi DP 기반 현/프렛 운지 최적화
│       │   ├── notation.py      # 마디 분할, 쉼표 채움, 붙임줄(tie) 계산
│       │   ├── lilypond.py      # 오선보 + TabStaff LilyPond 코드 생성 및 PDF 렌더링
│       │   └── pipeline.py      # 전체 변환 파이프라인 통합
│       └── static/              # 웹 프론트엔드 (index.html, styles.css, app.js)
├── samples/                     # 테스트/데모용 샘플 MIDI 파일 3종
├── scripts/make_samples.py      # 샘플 MIDI 생성 스크립트
├── tests/                       # 코어 파이프라인 및 API 통합 테스트
└── Dockerfile                   # Python + LilyPond + 한글 폰트 포함 배포 이미지
```
