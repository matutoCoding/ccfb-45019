struct Scene {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  lightDir: vec4<f32>,     // 太阳方向 (指向太阳)
  towerBase: vec4<f32>,    // xyz = 塔基
  towerTop: vec4<f32>,     // xyz = 塔顶, w = receiver 半径
  receiverC: vec4<f32>,    // xyz = 吸热器中心, w = 半高
  fieldRadius: f32,
  ambient: f32,
  exposure: f32,
  _pad: f32,
};

@group(0) @binding(0) var<uniform> S: Scene;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec3<f32>,
  @location(2) world: vec3<f32>,
};

@vertex
fn vsMain(
  @location(0) pos: vec3<f32>,
  @location(1) nrm: vec3<f32>,
  @location(2) col: vec3<f32>,
) -> VSOut {
  var o: VSOut;
  o.pos = S.viewProj * vec4<f32>(pos, 1.0);
  o.normal = nrm;
  o.color = col;
  o.world = pos;
  return o;
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let l = normalize(S.lightDir.xyz);
  // 定日镜面向太阳, 用半 Lambert + 边缘高光模拟镀银玻璃
  let ndl = max(dot(n, l), 0.0);
  let rim = pow(1.0 - abs(n.z), 3.0);
  let base = in.color;
  var c = base * (S.ambient + 0.75 * ndl) + vec3<f32>(0.35, 0.42, 0.5) * rim * 0.6;
  // 轻微按距离雾化
  let d = length(in.world.xz);
  let fog = smoothstep(S.fieldRadius * 1.4, S.fieldRadius * 3.2, d);
  c = mix(c, vec3<f32>(0.07, 0.09, 0.13), fog * 0.55);
  return vec4<f32>(c * S.exposure, 1.0);
}

// ---------------------------------------------------------------------------
// 塔 + 吸热器
// ---------------------------------------------------------------------------
struct TowerOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) world: vec3<f32>,
  @location(2) kind: f32,  // 0 = 塔身, 1 = 吸热器
};

@vertex
fn vsTower(@location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>, @location(2) kind: f32) -> TowerOut {
  var o: TowerOut;
  o.pos = S.viewProj * vec4<f32>(pos, 1.0);
  o.normal = nrm;
  o.world = pos;
  o.kind = kind;
  return o;
}

@fragment
fn fsTower(in: TowerOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let l = normalize(S.lightDir.xyz);
  let ndl = max(dot(n, l), 0.0);
  var c: vec3<f32>;
  if (in.kind > 0.5) {
    // 吸热器: 高温发亮 (橙白)
    let hot = clamp(0.6 + 0.4 * ndl, 0.0, 1.0);
    c = mix(vec3<f32>(1.0, 0.42, 0.12), vec3<f32>(1.0, 0.93, 0.78), hot);
  } else {
    c = vec3<f32>(0.55, 0.56, 0.58) * (0.35 + 0.65 * ndl);
  }
  return vec4<f32>(c, 1.0);
}
