use std::slice;

type Edge = [usize; 2];

struct Body {
    nodes: Vec<usize>,
    skin: Vec<Edge>,
    bands: Vec<Vec<Edge>>,
    band_count: usize,
    bounds: [f64; 4],
}

struct EdgeConstraint {
    nodes: Edge,
    compliance: f64,
    multiplier: f64,
}

struct AreaConstraint {
    nodes: [usize; 3],
    area: f64,
}

struct Pose<'a> {
    x: &'a mut [f64],
    y: &'a mut [f64],
}

struct ContactHistory {
    spacing: f64,
    friction: f64,
    rest_x: Vec<f64>,
    rest_y: Vec<f64>,
    previous_x: Vec<f64>,
    previous_y: Vec<f64>,
    inverse_mass: Vec<f64>,
}

#[derive(Clone, Copy)]
struct Chamber {
    left: f64,
    right: f64,
    roof: f64,
    floor: f64,
}

#[derive(Default)]
struct WallReaction {
    reaction: f64,
    moment: f64,
    bodies: Vec<usize>,
}

pub struct PressSolver {
    history: ContactHistory,
    center: f64,
    roof: f64,
    floor: f64,
    edges: Vec<EdgeConstraint>,
    faces: Vec<AreaConstraint>,
    bodies: Vec<Body>,
    walls: [WallReaction; 2],
}

#[inline(always)]
fn clamp(value: f64, low: f64, high: f64) -> f64 {
    value.min(high).max(low)
}

fn solve_edges(
    pose: &mut Pose<'_>,
    edges: &mut [EdgeConstraint],
    lengths: &[f64],
    inverse: &[f64],
) {
    let Pose { x, y } = pose;
    for (edge, &rest_length) in edges.iter_mut().zip(lengths) {
        let [a, b] = edge.nodes;
        let dx = x[b] - x[a];
        let dy = y[b] - y[a];
        let length = (dx * dx + dy * dy).sqrt();
        if length < 1e-8 {
            continue;
        }
        let change = (rest_length - length - edge.compliance * edge.multiplier)
            / (inverse[a] + inverse[b] + edge.compliance);
        edge.multiplier += change;
        let dx_per_mass = change * dx / length;
        let dy_per_mass = change * dy / length;
        x[a] -= inverse[a] * dx_per_mass;
        y[a] -= inverse[a] * dy_per_mass;
        x[b] += inverse[b] * dx_per_mass;
        y[b] += inverse[b] * dy_per_mass;
    }
}

fn solve_areas<const MINIMUM_ONLY: bool>(
    pose: &mut Pose<'_>,
    faces: &[AreaConstraint],
    inverse: &[f64],
    chamber: Chamber,
) -> bool {
    let Pose { x, y } = pose;
    let mut corrected = false;
    for face in faces {
        let [a, b, c] = face.nodes;
        let area = face.area;
        let (mut ax, mut ay) = (y[b] - y[c], x[c] - x[b]);
        let (mut bx, mut by) = (y[c] - y[a], x[a] - x[c]);
        let (mut cx, mut cy) = (y[a] - y[b], x[b] - x[a]);
        let current = bx * (x[b] - x[a]) + by * (y[b] - y[a]);
        let target = if MINIMUM_ONLY {
            if current >= 0.16 * area {
                continue;
            }
            // Match the reference's wall-aware signed-area correction.
            for (index, gx, gy) in [
                (a, &mut ax, &mut ay),
                (b, &mut bx, &mut by),
                (c, &mut cx, &mut cy),
            ] {
                if if *gx < 0.0 {
                    x[index] <= chamber.left
                } else {
                    x[index] >= chamber.right
                } {
                    *gx = 0.0;
                }
                if if *gy < 0.0 {
                    y[index] <= chamber.roof
                } else {
                    y[index] >= chamber.floor
                } {
                    *gy = 0.0;
                }
            }
            corrected = true;
            0.29 * area
        } else {
            area
        };
        let norm = inverse[a] * (ax * ax + ay * ay)
            + inverse[b] * (bx * bx + by * by)
            + inverse[c] * (cx * cx + cy * cy);
        let change = (target - current) / norm.max(1e-12);
        x[a] += change * inverse[a] * ax;
        y[a] += change * inverse[a] * ay;
        x[b] += change * inverse[b] * bx;
        y[b] += change * inverse[b] * by;
        x[c] += change * inverse[c] * cx;
        y[c] += change * inverse[c] * cy;
    }
    corrected
}

impl Body {
    fn index_skin(&mut self, pose: &Pose<'_>, spacing: f64) {
        let (mut left, mut right, mut top, mut bottom) = (
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
        );
        for &[id, _] in &self.skin {
            left = left.min(pose.x[id]);
            right = right.max(pose.x[id]);
            top = top.min(pose.y[id]);
            bottom = bottom.max(pose.y[id]);
        }
        self.bounds = [left, right, top, bottom];
        self.band_count = if self.skin.is_empty() {
            0
        } else {
            ((bottom - top) / spacing).floor() as usize + 1
        };
        if self.bands.len() < self.band_count {
            self.bands.resize_with(self.band_count, Vec::new);
        }
        for band in &mut self.bands[..self.band_count] {
            band.clear();
        }
        for &edge in &self.skin {
            let [a, b] = edge;
            let ay = pose.y[a];
            let by = pose.y[b];
            let first = ((ay.min(by) - top) / spacing).floor() as usize;
            let last = ((ay.max(by) - top) / spacing).floor() as usize;
            for band in &mut self.bands[first..=last] {
                band.push(edge);
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Contact {
    edge: Edge,
    along: f64,
    normal_x: f64,
    normal_y: f64,
    depth: f64,
}

fn digit_contacts<const SELF: bool>(
    pose: &mut Pose<'_>,
    history: &ContactHistory,
    sample: &Body,
    target: &Body,
    skin: f64,
) {
    let [left, right, top, bottom] = target.bounds;
    let [sample_left, sample_right, sample_top, sample_bottom] = sample.bounds;
    if sample_left > right + skin
        || sample_right < left - skin
        || sample_top > bottom + skin
        || sample_bottom < top - skin
        || target.band_count == 0
    {
        return;
    }
    let Pose { x, y } = pose;
    let ContactHistory {
        spacing,
        friction,
        rest_x,
        rest_y,
        previous_x,
        previous_y,
        inverse_mass,
    } = history;
    for &[id, _] in &sample.skin {
        let (px, py) = (x[id], y[id]);
        if px < left - skin || px > right + skin || py < top - skin || py > bottom + skin {
            continue;
        }
        let band = ((py - top) / spacing).floor() as i32;
        let bands = &target.bands[..target.band_count];
        let mut inside = false;
        if !SELF && let Some(edges) = bands.get(band as usize) {
            for &[a, b] in edges {
                if (y[a] > py) != (y[b] > py)
                    && px < x[a] + (py - y[a]) * (x[b] - x[a]) / (y[b] - y[a])
                {
                    inside = !inside;
                }
            }
        }
        let search = if SELF { spacing * 0.55 } else { skin };
        let mut best = if inside {
            f64::INFINITY
        } else {
            search * search
        };
        let first = (band - 1).max(0);
        let last = (band + 1).min(target.band_count as i32 - 1);
        let mut nearest = None;
        for index in first..=last {
            for &[a, b] in &bands[index as usize] {
                let dx = x[b] - x[a];
                let dy = y[b] - y[a];
                let length_squared = dx * dx + dy * dy;
                if length_squared < 1e-12 {
                    continue;
                }
                let t = clamp(
                    ((px - x[a]) * dx + (py - y[a]) * dy) / length_squared,
                    0.0,
                    1.0,
                );
                let sx = px - x[a] - t * dx;
                let sy = py - y[a] - t * dy;
                let distance_squared = sx * sx + sy * sy;
                if distance_squared >= best {
                    continue;
                }

                let (normal_x, normal_y, depth) = if SELF {
                    if t <= 0.0 || t >= 1.0 || a == id || b == id {
                        continue;
                    }
                    let rx = rest_x[id] - (1.0 - t) * rest_x[a] - t * rest_x[b];
                    let ry = rest_y[id] - (1.0 - t) * rest_y[a] - t * rest_y[b];
                    let exclusion = 1.35 * spacing;
                    if rx * rx + ry * ry < exclusion * exclusion {
                        continue;
                    }
                    let old_dx = previous_x[b] - previous_x[a];
                    let old_dy = previous_y[b] - previous_y[a];
                    let old_x = previous_x[id] - previous_x[a] - t * old_dx;
                    let old_y = previous_y[id] - previous_y[a] - t * old_dy;
                    // Only remote edges approached from their exterior can
                    // collide with this vertex as a fold closes.
                    if old_x * old_dy - old_y * old_dx < -2.0 * skin * old_dx.hypot(old_dy) {
                        continue;
                    }
                    let length = length_squared.sqrt();
                    let nx = dy / length;
                    let ny = -dx / length;
                    let depth = -(sx * nx + sy * ny);
                    if depth <= -skin {
                        continue;
                    }
                    (nx, ny, depth)
                } else {
                    let distance = distance_squared.sqrt();
                    let sign = if inside { 1.0 } else { -1.0 };
                    if distance_squared > 1e-14 {
                        let direction = -sign / distance;
                        (sx * direction, sy * direction, sign * distance)
                    } else {
                        let length = length_squared.sqrt();
                        (dy / length, -dx / length, sign * distance)
                    }
                };
                best = distance_squared;
                nearest = Some(Contact {
                    edge: [a, b],
                    along: t,
                    normal_x,
                    normal_y,
                    depth,
                });
            }
        }
        if let Some(Contact {
            edge: [a, b],
            along,
            normal_x,
            normal_y,
            depth,
        }) = nearest
        {
            let u = 1.0 - along;
            let mass = inverse_mass[id] + inverse_mass[a] * u * u + inverse_mass[b] * along * along;
            let normal = (skin + depth) / mass;
            let dx =
                px - previous_x[id] - u * (x[a] - previous_x[a]) - along * (x[b] - previous_x[b]);
            let dy =
                py - previous_y[id] - u * (y[a] - previous_y[a]) - along * (y[b] - previous_y[b]);
            let tangent = clamp(
                (dx * normal_y - dy * normal_x) / mass,
                -friction * normal,
                friction * normal,
            );
            let cx = normal * normal_x - tangent * normal_y;
            let cy = normal * normal_y + tangent * normal_x;
            x[id] += inverse_mass[id] * cx;
            y[id] += inverse_mass[id] * cy;
            x[a] -= inverse_mass[a] * u * cx;
            y[a] -= inverse_mass[a] * u * cy;
            x[b] -= inverse_mass[b] * along * cx;
            y[b] -= inverse_mass[b] * along * cy;
        }
    }
}

fn contact_digits(pose: &mut Pose<'_>, history: &ContactHistory, bodies: &mut [Body]) {
    let skin = history.spacing * 0.12;
    for body in bodies.iter_mut() {
        body.index_skin(pose, history.spacing);
    }
    for body in bodies.iter() {
        digit_contacts::<true>(pose, history, body, body, skin);
    }
    for (i, left) in bodies.iter().enumerate() {
        for right in &bodies[i + 1..] {
            digit_contacts::<false>(pose, history, left, right, skin);
            digit_contacts::<false>(pose, history, right, left, skin);
        }
    }
}

fn contact_walls(
    pose: &mut Pose<'_>,
    history: &ContactHistory,
    chamber: Chamber,
    bodies: &[Body],
    walls: &mut [WallReaction; 2],
) {
    let Pose { x, y } = pose;
    for (index, body) in bodies.iter().enumerate() {
        for &id in &body.nodes {
            let dx = clamp(x[id], chamber.left, chamber.right) - x[id];
            if dx != 0.0 {
                x[id] += dx;
                let limit = history.friction * dx.abs();
                y[id] -= clamp(y[id] - history.previous_y[id], -limit, limit);
                let reaction = dx.abs() / history.inverse_mass[id];
                let wall = &mut walls[usize::from(dx < 0.0)];
                if !wall.bodies.contains(&index) {
                    wall.bodies.push(index);
                }
                wall.reaction += reaction;
                wall.moment += reaction * y[id];
            }
            let dy = clamp(y[id], chamber.roof, chamber.floor) - y[id];
            if dy != 0.0 {
                y[id] += dy;
                let friction = history.friction * dy.abs();
                x[id] = clamp(
                    x[id] - clamp(x[id] - history.previous_x[id], -friction, friction),
                    chamber.left,
                    chamber.right,
                );
            }
        }
    }
}

/// Allocates the immutable mesh and reusable contact workspace for one clock pose.
/// # Safety
/// Inputs must be valid arrays of the supplied lengths. Offsets must cover each
/// body's subset of the node and skin arrays, and all mesh indices must be valid.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn press_solver_create(
    rest_x: *const f64,
    rest_y: *const f64,
    inverse_mass: *const f64,
    node_count: usize,
    edge_nodes: *const [u32; 2],
    compliance: *const f64,
    edge_count: usize,
    face_nodes: *const [u32; 3],
    areas: *const f64,
    face_count: usize,
    body_nodes: *const u32,
    node_offsets: *const u32,
    skin_edges: *const [u32; 2],
    skin_offsets: *const u32,
    body_count: usize,
    spacing: f64,
    friction: f64,
    center: f64,
    roof: f64,
    floor: f64,
) -> *mut PressSolver {
    let node_offsets = unsafe { slice::from_raw_parts(node_offsets, body_count + 1) };
    let skin_offsets = unsafe { slice::from_raw_parts(skin_offsets, body_count + 1) };
    let body_nodes =
        unsafe { slice::from_raw_parts(body_nodes, node_offsets[body_count] as usize) };
    let skin_edges =
        unsafe { slice::from_raw_parts(skin_edges, skin_offsets[body_count] as usize) };
    let edges = unsafe { slice::from_raw_parts(edge_nodes, edge_count) }
        .iter()
        .zip(unsafe { slice::from_raw_parts(compliance, edge_count) })
        .map(|(&nodes, &compliance)| EdgeConstraint {
            nodes: nodes.map(|n| n as usize),
            compliance,
            multiplier: 0.0,
        })
        .collect();
    let faces = unsafe { slice::from_raw_parts(face_nodes, face_count) }
        .iter()
        .zip(unsafe { slice::from_raw_parts(areas, face_count) })
        .map(|(&nodes, &area)| AreaConstraint {
            nodes: nodes.map(|n| n as usize),
            area,
        })
        .collect();
    let bodies = (0..body_count)
        .map(|i| Body {
            nodes: body_nodes[node_offsets[i] as usize..node_offsets[i + 1] as usize]
                .iter()
                .map(|&n| n as usize)
                .collect(),
            skin: skin_edges[skin_offsets[i] as usize..skin_offsets[i + 1] as usize]
                .iter()
                .map(|edge| edge.map(|n| n as usize))
                .collect(),
            bands: Vec::new(),
            band_count: 0,
            bounds: [0.0; 4],
        })
        .collect();
    Box::into_raw(Box::new(PressSolver {
        history: ContactHistory {
            spacing,
            friction,
            rest_x: unsafe { slice::from_raw_parts(rest_x, node_count) }.to_vec(),
            rest_y: unsafe { slice::from_raw_parts(rest_y, node_count) }.to_vec(),
            inverse_mass: unsafe { slice::from_raw_parts(inverse_mass, node_count) }.to_vec(),
            previous_x: vec![0.0; node_count],
            previous_y: vec![0.0; node_count],
        },
        center,
        roof,
        floor,
        edges,
        faces,
        bodies,
        walls: [WallReaction::default(), WallReaction::default()],
    }))
}

/// Executes the coupled edge, area, friction and contact sweeps of one step.
/// # Safety
/// The pointer must name a live solver. Position, length and reaction buffers
/// must be disjoint and match the node, edge and wall dimensions of the solver.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn press_solver_step(
    solver: *mut PressSolver,
    x: *mut f64,
    y: *mut f64,
    lengths: *const f64,
    reactions: *mut f64,
    width: f64,
    iterations: usize,
) {
    let solver = unsafe { &mut *solver };
    let n = solver.history.inverse_mass.len();
    let mut pose = Pose {
        x: unsafe { slice::from_raw_parts_mut(x, n) },
        y: unsafe { slice::from_raw_parts_mut(y, n) },
    };
    let count = solver.bodies.len();
    let stride = count + 2;
    let lengths = unsafe { slice::from_raw_parts(lengths, solver.edges.len()) };
    let reactions = unsafe { slice::from_raw_parts_mut(reactions, 2 * stride) };
    let chamber = Chamber {
        left: solver.center - width * 0.5,
        right: solver.center + width * 0.5,
        roof: solver.roof,
        floor: solver.floor,
    };
    solver.history.previous_x.copy_from_slice(pose.x);
    solver.history.previous_y.copy_from_slice(pose.y);
    for edge in &mut solver.edges {
        edge.multiplier = 0.0;
    }
    for wall in &mut solver.walls {
        wall.reaction = 0.0;
        wall.moment = 0.0;
        wall.bodies.clear();
    }
    let inverse = &solver.history.inverse_mass;
    for _ in 0..iterations {
        solve_edges(&mut pose, &mut solver.edges, lengths, inverse);
        solve_areas::<false>(&mut pose, &solver.faces, inverse, chamber);
        contact_digits(&mut pose, &solver.history, &mut solver.bodies);
        contact_walls(
            &mut pose,
            &solver.history,
            chamber,
            &solver.bodies,
            &mut solver.walls,
        );
    }
    for _ in 0..4 {
        contact_digits(&mut pose, &solver.history, &mut solver.bodies);
        contact_walls(
            &mut pose,
            &solver.history,
            chamber,
            &solver.bodies,
            &mut solver.walls,
        );
        solve_areas::<true>(&mut pose, &solver.faces, inverse, chamber);
    }
    for _ in 0..32 {
        if !solve_areas::<true>(&mut pose, &solver.faces, inverse, chamber) {
            break;
        }
        contact_walls(
            &mut pose,
            &solver.history,
            chamber,
            &solver.bodies,
            &mut solver.walls,
        );
    }
    for (row, wall) in reactions.chunks_exact_mut(stride).zip(&solver.walls) {
        row[0] = wall.reaction;
        row[1] = wall.moment;
        row[2..].fill(-1.0);
        for (body, &id) in row[2..].iter_mut().zip(&wall.bodies) {
            *body = id as f64;
        }
    }
}

/// # Safety
/// The pointer must have come from `press_solver_create` and still be live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn press_solver_dispose(solver: *mut PressSolver) {
    drop(unsafe { Box::from_raw(solver) });
}
