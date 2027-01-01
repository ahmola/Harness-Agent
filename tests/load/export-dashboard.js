// 테스트 구간의 Grafana 대시보드 데이터를 파일로 저장 (run.sh가 k6 테스트 직후 실행)
//   대시보드 JSON에 있는 패널 쿼리를 그대로 Prometheus에 다시 보내, 테스트 시작~끝 구간의 시계열을 받아 저장
//   → 패널을 추가·수정해도 이 파일은 고칠 필요 없음
//   Prometheus·Grafana의 데이터는 건드리지 않고 복사만 함
//
// 환경 변수: START, END (Unix 초), OUT (저장할 파일 경로)
// k6는 파일을 쓸 수 없으므로 setup()에서 받은 데이터를 handleSummary()에서 파일로 씀

import http from 'k6/http';

const PROMETHEUS = __ENV.PROMETHEUS_URL || 'http://prometheus:9090';
const STEP = 5;                                            // Prometheus 수집 간격과 같게 (prometheus.yml의 scrape_interval)
const dashboard = JSON.parse(open('/dashboards/llm-load-test.json'));

export const options = { vus: 1, iterations: 1 };

const isoTime = (unixSeconds) => new Date(unixSeconds * 1000).toISOString();

// 접힌 행(row) 안의 패널까지 모두 꺼냄
function allPanels(panels) {
  const out = [];
  for (const p of panels || []) {
    if (p.type === 'row') out.push(...allPanels(p.panels));
    else out.push(p);
  }
  return out;
}

// Grafana 범례 형식({{code}} 등)을 실제 라벨 값으로 바꿈
function legend(format, labels) {
  if (!format) return Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(', ') || 'value';
  return format.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => labels[k] ?? '');
}

// Prometheus는 0 ÷ 0(예: 요청이 없던 구간의 거절률)을 "NaN"으로 돌려줌. JSON에 쓸 수 없는 값이라 null(값 없음)로 저장
function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// 쿼리 1개를 테스트 구간으로 실행. 실패하면 이유를 함께 남김
function queryRange({ expr, legendFormat }, start, end) {
  const url = `${PROMETHEUS}/api/v1/query_range?query=${encodeURIComponent(expr)}&start=${start}&end=${end}&step=${STEP}`;
  const res = http.get(url, { timeout: '30s' });
  if (res.status !== 200) {
    return { expr, series: [], error: `status ${res.status}: ${String(res.body).slice(0, 200)}` };
  }
  const series = res.json().data.result.map(({ metric, values }) => ({
    name: legend(legendFormat, metric),
    labels: metric,
    values: values.map(([t, v]) => [isoTime(t), toNumber(v)]),
  }));
  return { expr, series };
}

export function setup() {
  const ping = http.get(`${PROMETHEUS}/-/ready`, { timeout: '5s' });
  if (ping.status !== 200) return { error: `Prometheus(${PROMETHEUS})에 연결할 수 없음: status ${ping.status}` };

  const start = Number(__ENV.START);
  const end = Number(__ENV.END);
  const panels = allPanels(dashboard.panels)
    .map((panel) => ({
      title: panel.title,
      unit: panel.fieldConfig?.defaults?.unit,
      queries: (panel.targets || []).filter((t) => t.expr).map((t) => queryRange(t, start, end)),
    }))
    .filter((panel) => panel.queries.length);

  return {
    exported_at: new Date().toISOString(),
    dashboard: dashboard.title,
    range: { start: isoTime(start), end: isoTime(end), step_seconds: STEP },
    panels,
  };
}

export default function () {}

export function handleSummary(data) {
  const result = data.setup_data || { error: '데이터를 받지 못함' };
  if (result.error) return { stdout: `대시보드 데이터 저장 실패: ${result.error}\n` };
  const series = result.panels.reduce((n, p) => n + p.queries.reduce((m, q) => m + q.series.length, 0), 0);
  return {
    stdout: `대시보드 데이터 저장: 패널 ${result.panels.length}개, 시계열 ${series}개\n`,
    [__ENV.OUT]: JSON.stringify(result, null, 2),
  };
}
