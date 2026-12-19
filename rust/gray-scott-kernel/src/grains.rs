use std::slice;

type Grain = [f64; 9];
const X: usize = 0;
const Y: usize = 1;
const VX: usize = 2;
const VY: usize = 3;
const RADIUS: usize = 4;
const INVERSE_MASS: usize = 5;
const OLD_X: usize = 6;
const OLD_Y: usize = 7;
const RELEASE_TIME: usize = 8;
const ACTIVE: u8 = 1;
const RELEASED: u8 = 2;
const DEPOSITED: u8 = 4;
const LEGEND_HIT: u8 = 8;
const BOUNDARY_EXIT: u8 = 16;
const BAND_HEIGHT: f64 = 8.0;

struct Hash<'a> {
    head: &'a mut [i32],
    next: &'a mut [i32],
    columns: usize,
    rows: usize,
    offset: i32,
    pitch: f64,
}

impl Hash<'_> {
    fn coordinates(&self, grain: &Grain) -> (i32, i32) {
        (
            (grain[X] / self.pitch).floor() as i32 + self.offset,
            (grain[Y] / self.pitch).floor() as i32 + self.offset,
        )
    }

    fn bucket(&self, x: i32, y: i32) -> Option<usize> {
        (x >= 0 && x < self.columns as i32 && y >= 0 && y < self.rows as i32)
            .then(|| y as usize * self.columns + x as usize)
    }

    fn rebuild(&mut self, grains: &[Grain], flags: &[u8]) {
        self.head.fill(-1);
        self.next.fill(-1);
        for (index, grain) in grains.iter().enumerate() {
            if flags[index] & ACTIVE == 0 {
                continue;
            }
            let (x, y) = self.coordinates(grain);
            if let Some(bucket) = self.bucket(x, y) {
                self.next[index] = self.head[bucket];
                self.head[bucket] = index as i32;
            }
        }
    }
}

fn collide(
    grains: &mut [Grain],
    flags: &mut [u8],
    hash: &mut Hash,
    mut arrivals: Option<(&mut [f64], f64)>,
) {
    hash.rebuild(grains, flags);
    for index in 0..grains.len() {
        if flags[index] & ACTIVE == 0 {
            continue;
        }
        let (x, y) = hash.coordinates(&grains[index]);
        for oy in -1..=1 {
            for ox in -1..=1 {
                let Some(bucket) = hash.bucket(x + ox, y + oy) else {
                    continue;
                };
                let mut neighbor = hash.head[bucket];
                while neighbor >= 0 {
                    let other = neighbor as usize;
                    neighbor = hash.next[other];
                    if other <= index {
                        continue;
                    }
                    let (left, right) = grains.split_at_mut(other);
                    let a = &mut left[index];
                    let b = &mut right[0];
                    let dx = b[X] - a[X];
                    let dy = b[Y] - a[Y];
                    let distance_squared = dx * dx + dy * dy;
                    let diameter = a[RADIUS] + b[RADIUS];
                    if distance_squared >= diameter * diameter {
                        continue;
                    }
                    let distance = distance_squared.sqrt().max(1e-6);
                    let nx = dx / distance;
                    let ny = dy / distance;
                    if flags[index] & flags[other] & RELEASED != 0 {
                        if ny > 0.35
                            && flags[other] & DEPOSITED != 0
                            && flags[index] & DEPOSITED == 0
                        {
                            flags[index] |= DEPOSITED;
                            if let Some((times, time)) = &mut arrivals {
                                times[index] = *time;
                            }
                        }
                        if ny < -0.35
                            && flags[index] & DEPOSITED != 0
                            && flags[other] & DEPOSITED == 0
                        {
                            flags[other] |= DEPOSITED;
                            if let Some((times, time)) = &mut arrivals {
                                times[other] = *time;
                            }
                        }
                    }
                    let mass = a[INVERSE_MASS] + b[INVERSE_MASS];
                    let correction = (diameter - distance) * 0.72 / mass;
                    a[X] -= nx * correction * a[INVERSE_MASS];
                    a[Y] -= ny * correction * a[INVERSE_MASS];
                    b[X] += nx * correction * b[INVERSE_MASS];
                    b[Y] += ny * correction * b[INVERSE_MASS];

                    let rx = b[VX] - a[VX];
                    let ry = b[VY] - a[VY];
                    let vn = rx * nx + ry * ny;
                    if vn >= 0.0 {
                        continue;
                    }
                    let push = -1.18 * vn / mass;
                    let mut tx = rx - vn * nx;
                    let mut ty = ry - vn * ny;
                    let tangent = (tx * tx + ty * ty).sqrt();
                    if tangent > 1e-8 {
                        tx /= tangent;
                        ty /= tangent;
                    }
                    let friction = (-tangent / mass).clamp(-0.44 * push, 0.44 * push);
                    let ix = push * nx + friction * tx;
                    let iy = push * ny + friction * ty;
                    a[VX] -= ix * a[INVERSE_MASS];
                    a[VY] -= iy * a[INVERSE_MASS];
                    b[VX] += ix * b[INVERSE_MASS];
                    b[VY] += iy * b[INVERSE_MASS];
                }
            }
        }
    }
}

struct Contour<'a> {
    edges: &'a [[f64; 4]],
    bands: &'a [u32],
}

impl Contour<'_> {
    fn contains(&self, x: f64, y: f64) -> bool {
        let band = (y / BAND_HEIGHT).floor() as i32;
        if band < 0 || band as usize + 1 >= self.bands.len() {
            return false;
        }
        let band = band as usize;
        let mut inside = false;
        for &[ax, ay, bx, by] in
            &self.edges[self.bands[band] as usize..self.bands[band + 1] as usize]
        {
            if (ay > y) != (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax) {
                inside = !inside;
            }
        }
        inside
    }
}

struct Chamber<'a> {
    contour: Contour<'a>,
    normals: &'a [[f64; 2]],
    segments: &'a [[f64; 4]],
    buckets: &'a [u32],
    outlets: &'a [[f64; 6]],
    outlet_points: &'a [[f64; 2]],
    wall_pitch: f64,
    wall_columns: i32,
    wall_offset: i32,
    dt: f64,
}

impl Chamber<'_> {
    fn near_wall(&self, grain: &Grain) -> bool {
        let x = (grain[X] / self.wall_pitch).floor() as i32 + self.wall_offset;
        let y = (grain[Y] / self.wall_pitch).floor() as i32 + self.wall_offset;
        let key = y * self.wall_columns + x;
        if key < 0 || key as usize + 1 >= self.buckets.len() {
            return false;
        }
        let key = key as usize;
        let travel = (grain[VX] * grain[VX] + grain[VY] * grain[VY]).sqrt() * self.dt;
        let limit = grain[RADIUS] + travel.max(0.65);
        self.segments[self.buckets[key] as usize..self.buckets[key + 1] as usize]
            .iter()
            .any(|&[ax, ay, bx, by]| {
                let (dx, dy) = (bx - ax, by - ay);
                let length = dx * dx + dy * dy;
                let t = if length > 1e-12 {
                    (((grain[X] - ax) * dx + (grain[Y] - ay) * dy) / length).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let (offset_x, offset_y) = (grain[X] - (ax + t * dx), grain[Y] - (ay + t * dy));
                offset_x * offset_x + offset_y * offset_y <= limit * limit
            })
    }

    fn open(&self, component: usize, x: f64, y: f64, radius: f64) -> bool {
        let [center, width, tolerance, inset, start, end] = self.outlets[component];
        if (x - center).abs() > width - radius * 0.15 {
            return false;
        }
        let points = &self.outlet_points[start as usize..end as usize];
        if points.len() == 1 && points[0][0].is_nan() {
            return y + radius >= points[0][1] - inset;
        }
        let minimum_y = y - radius * 0.35;
        let (mut nearest_y, mut best) = (f64::INFINITY, f64::INFINITY);
        for &[px, py] in points {
            let distance = (px - x).abs();
            if distance <= tolerance && py >= minimum_y {
                let score = py - minimum_y + distance * 0.35;
                if score < best {
                    nearest_y = py;
                    best = score;
                }
            }
        }
        y + radius >= nearest_y - inset
    }

    fn resolve(
        &self,
        grain: &mut Grain,
        flags: &mut u8,
        component: usize,
        trace: &mut Option<(&mut [[f64; 3]], usize)>,
    ) {
        if *flags & RELEASED != 0 || !self.near_wall(grain) {
            return;
        }
        let r = grain[RADIUS];
        if self.open(component, grain[X], grain[Y], r) {
            *flags |= RELEASED;
            return;
        }
        let revert = |p: &mut Grain| {
            p[X] = p[OLD_X];
            p[Y] = p[OLD_Y];
            p[VX] *= -0.12;
            p[VY] *= -0.12;
        };
        for _ in 0..3 {
            let (mut nx, mut ny, mut outside) = (0.0, 0.0, 0);
            for &[sx, sy] in self.normals {
                let (x, y) = (grain[X] + sx * r, grain[Y] + sy * r);
                if !self.contour.contains(x, y) && !self.open(component, x, y, 0.2 * r) {
                    nx -= sx;
                    ny -= sy;
                    outside += 1;
                }
            }
            if outside == 0 {
                break;
            }
            let length = (nx * nx + ny * ny).sqrt();
            if length < 1e-6 {
                revert(grain);
                return;
            }
            nx /= length;
            ny /= length;
            if let Some((contacts, size)) = trace {
                contacts[*size] = [
                    grain[X] - nx * r,
                    grain[Y] - ny * r,
                    (outside as f64 / 8.0).min(1.0),
                ];
                *size += 1;
            }
            let correction = (r * 0.72).min(0.22 + outside as f64 * r * 0.13);
            grain[X] += nx * correction;
            grain[Y] += ny * correction;
            let vn = grain[VX] * nx + grain[VY] * ny;
            if vn < 0.0 {
                grain[VX] = -vn * 0.16 * nx + (grain[VX] - vn * nx) * 0.58;
                grain[VY] = -vn * 0.16 * ny + (grain[VY] - vn * ny) * 0.58;
            }
        }
        if !self.contour.contains(grain[X], grain[Y])
            && !self.open(component, grain[X], grain[Y], r)
        {
            revert(grain);
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn grain_chamber_step(
    grains: *mut Grain,
    flags: *mut u8,
    components: *const u32,
    times: *mut f64,
    count: usize,
    head: *mut i32,
    next: *mut i32,
    columns: usize,
    rows: usize,
    offset: i32,
    pitch: f64,
    edges: *const [f64; 4],
    bands: *const u32,
    band_count: usize,
    normals: *const [f64; 2],
    segments: *const [f64; 4],
    buckets: *const u32,
    bucket_count: usize,
    outlets: *const [f64; 6],
    outlet_count: usize,
    outlet_points: *const [f64; 2],
    point_count: usize,
    trace: *mut [f64; 3],
    dimensions: *const [f64; 8],
    time: f64,
) -> usize {
    let grains = unsafe { slice::from_raw_parts_mut(grains, count) };
    let flags = unsafe { slice::from_raw_parts_mut(flags, count) };
    let components = unsafe { slice::from_raw_parts(components, count) };
    let (exits, arrivals) =
        unsafe { slice::from_raw_parts_mut(times, count * 2) }.split_at_mut(count);
    let bands = unsafe { slice::from_raw_parts(bands, band_count) };
    let buckets = unsafe { slice::from_raw_parts(buckets, bucket_count) };
    let [
        width,
        height,
        floor,
        dt,
        gravity,
        wall_pitch,
        wall_columns,
        wall_offset,
    ] = unsafe { *dimensions };
    let chamber = Chamber {
        contour: Contour {
            bands,
            edges: unsafe { slice::from_raw_parts(edges, bands[band_count - 1] as usize) },
        },
        normals: unsafe { slice::from_raw_parts(normals, 12) },
        segments: unsafe { slice::from_raw_parts(segments, buckets[bucket_count - 1] as usize) },
        buckets,
        outlets: unsafe { slice::from_raw_parts(outlets, outlet_count) },
        outlet_points: unsafe { slice::from_raw_parts(outlet_points, point_count) },
        wall_pitch,
        wall_columns: wall_columns as i32,
        wall_offset: wall_offset as i32,
        dt,
    };
    let mut hash = Hash {
        head: unsafe { slice::from_raw_parts_mut(head, columns * rows) },
        next: unsafe { slice::from_raw_parts_mut(next, count) },
        columns,
        rows,
        offset,
        pitch,
    };
    let mut trace =
        (!trace.is_null()).then(|| (unsafe { slice::from_raw_parts_mut(trace, 12 * count) }, 0));

    for grain in grains.iter_mut() {
        grain[OLD_X] = grain[X];
        grain[OLD_Y] = grain[Y];
        grain[VY] += gravity * dt;
        grain[VX] *= 0.9992;
        grain[VY] *= 0.9992;
        grain[X] += grain[VX] * dt;
        grain[Y] += grain[VY] * dt;
    }
    for iteration in 0..4 {
        for (index, grain) in grains.iter_mut().enumerate() {
            let flag = &mut flags[index];
            chamber.resolve(grain, flag, components[index] as usize, &mut trace);
            if *flag & RELEASED != 0 {
                if exits[index] == 0.0 {
                    exits[index] = time;
                }
                if grain[Y] + grain[RADIUS] > floor {
                    grain[Y] = floor - grain[RADIUS];
                    if grain[VY] > 0.0 {
                        grain[VY] *= -0.12;
                    }
                    grain[VX] *= 0.72;
                    if grain[VY].abs() < 0.28 {
                        grain[VY] = 0.0;
                    }
                    if *flag & DEPOSITED == 0 {
                        *flag |= DEPOSITED;
                        arrivals[index] = time;
                    }
                }
            }
            if iteration == 3 {
                let r = grain[RADIUS];
                if grain[X] < -r || grain[X] > width + r || grain[Y] < -r || grain[Y] > height + r {
                    *flag |= BOUNDARY_EXIT;
                }
            }
        }
        if iteration < 3 {
            collide(grains, flags, &mut hash, Some((arrivals, time)));
        }
    }
    trace.map_or(0, |(_, size)| size)
}

struct Walls<'a> {
    width: f64,
    floor: f64,
    legend: &'a [f64; 4],
    contour: Contour<'a>,
    normals: &'a [[f64; 2]],
}

impl Walls<'_> {
    fn contains(&self, x: f64, y: f64) -> bool {
        if y < 0.0 || x < 0.0 || x >= self.width {
            return false;
        }
        self.contour.contains(x, y)
    }

    fn resolve(&self, grain: &mut Grain, flags: &mut u8) {
        if *flags & ACTIVE == 0 {
            return;
        }
        let radius = grain[RADIUS];
        let (mut x, mut y) = (0.0, 0.0);
        let mut contacts = 0;
        for &[nx, ny] in self.normals {
            if self.contains(grain[X] + nx * radius, grain[Y] + ny * radius) {
                x -= nx;
                y -= ny;
                contacts += 1;
            }
        }
        if self.contains(grain[X], grain[Y]) {
            contacts += 3;
        }
        if contacts != 0 {
            let [left, top, right, bottom] = *self.legend;
            if grain[X] + radius >= left
                && grain[X] - radius <= right
                && grain[Y] + radius >= top
                && grain[Y] - radius <= bottom
            {
                *flags |= LEGEND_HIT;
            }
            let magnitude = (x * x + y * y).sqrt();
            if magnitude < 1e-6 {
                grain[X] = grain[OLD_X];
                grain[Y] = grain[OLD_Y];
                grain[VX] *= -0.18;
                grain[VY] *= -0.18;
            } else {
                let nx = x / magnitude;
                let ny = y / magnitude;
                let correction = (radius * 0.8).min(0.3 + contacts as f64 * radius * 0.12);
                grain[X] += nx * correction;
                grain[Y] += ny * correction;
                let velocity = grain[VX] * nx + grain[VY] * ny;
                if velocity < 0.0 {
                    let tx = grain[VX] - velocity * nx;
                    let ty = grain[VY] - velocity * ny;
                    grain[VX] = -velocity * 0.16 * nx + tx * 0.58;
                    grain[VY] = -velocity * 0.16 * ny + ty * 0.58;
                }
            }
        }
        if grain[X] - radius < 8.0 {
            grain[X] = 8.0 + radius;
            if grain[VX] < 0.0 {
                grain[VX] *= -0.16;
            }
        }
        if grain[X] + radius > self.width - 8.0 {
            grain[X] = self.width - 8.0 - radius;
            if grain[VX] > 0.0 {
                grain[VX] *= -0.16;
            }
        }
        if grain[Y] + radius > self.floor {
            grain[Y] = self.floor - radius;
            if grain[VY] > 0.0 {
                grain[VY] *= -0.12;
            }
            *flags |= DEPOSITED;
            grain[VX] *= 0.72;
            if grain[VY].abs() < 0.28 {
                grain[VY] = 0.0;
            }
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn grain_flow_advance(
    grains: *mut Grain,
    flags: *mut u8,
    count: usize,
    head: *mut i32,
    next: *mut i32,
    columns: usize,
    rows: usize,
    offset: i32,
    pitch: f64,
    edges: *const [f64; 4],
    bands: *const u32,
    band_count: usize,
    normals: *const [f64; 2],
    normal_count: usize,
    legend: *const [f64; 4],
    width: f64,
    floor: f64,
    dt: f64,
    gravity: f64,
    start: usize,
    steps: usize,
) {
    let grains = unsafe { slice::from_raw_parts_mut(grains, count) };
    let flags = unsafe { slice::from_raw_parts_mut(flags, count) };
    let bands = unsafe { slice::from_raw_parts(bands, band_count) };
    let edges = unsafe { slice::from_raw_parts(edges, bands[band_count - 1] as usize) };
    let normals = unsafe { slice::from_raw_parts(normals, normal_count) };
    let legend = unsafe { &*legend };
    let walls = Walls {
        width,
        floor,
        legend,
        contour: Contour { edges, bands },
        normals,
    };
    let head = unsafe { slice::from_raw_parts_mut(head, columns * rows) };
    let next = unsafe { slice::from_raw_parts_mut(next, count) };
    let mut hash = Hash {
        head,
        next,
        columns,
        rows,
        offset,
        pitch,
    };
    for step in start + 1..=start + steps {
        let time = step as f64 * dt;
        for (grain, flags) in grains.iter_mut().zip(flags.iter_mut()) {
            if *flags & ACTIVE == 0 && time >= grain[RELEASE_TIME] {
                *flags |= ACTIVE | RELEASED;
            }
            if *flags & ACTIVE == 0 {
                continue;
            }
            grain[OLD_X] = grain[X];
            grain[OLD_Y] = grain[Y];
            grain[VY] += gravity * dt;
            grain[VX] *= 0.999;
            grain[VY] *= 0.999;
            grain[X] += dt * grain[VX];
            grain[Y] += dt * grain[VY];
        }
        for _ in 0..2 {
            for (grain, flags) in grains.iter_mut().zip(flags.iter_mut()) {
                walls.resolve(grain, flags);
            }
            collide(grains, flags, &mut hash, None);
        }
        for (grain, flags) in grains.iter_mut().zip(flags.iter_mut()) {
            walls.resolve(grain, flags);
        }
    }
}
