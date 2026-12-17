use std::{f64::consts::TAU, slice};

#[derive(Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}

impl Point {
    fn dot(self, other: Self) -> f64 {
        self.x * other.x + self.y * other.y
    }

    fn from(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    fn minus(self, other: Self) -> Self {
        Self::from(self.x - other.x, self.y - other.y)
    }

    fn length_squared(self) -> f64 {
        self.dot(self)
    }

    fn scale(self, amount: f64) -> Self {
        Self::from(self.x * amount, self.y * amount)
    }

    fn plus(self, other: Self) -> Self {
        Self::from(self.x + other.x, self.y + other.y)
    }

    fn cross(self, other: Self) -> f64 {
        self.x * other.y - self.y * other.x
    }
}

struct Shape {
    center: Point,
    sin: f64,
    cos: f64,
    height: f64,
    axial: f64,
    lateral: f64,
    fold: f64,
    phase: f64,
}

impl Shape {
    fn transform(&self, point: Point) -> Point {
        let rx = self.cos * point.x - self.sin * point.y;
        let ry = self.sin * point.x + self.cos * point.y;
        if self.fold == 0.0 {
            return Point::from(
                self.center.x + rx * self.axial,
                self.center.y + ry * self.lateral,
            );
        }
        // Two sequential shears leave a continuous sheet with permanent folds.
        let angle = 1.45 * TAU * ry / self.height + self.phase;
        let fold_x = self.fold * (angle.sin() + 0.26 * (2.0 * angle + 0.65).sin());
        let x = rx * self.axial + fold_x;
        let fold_y = 0.58 * self.fold * (1.12 * TAU * x / self.height - self.phase * 0.7).sin();
        Point::from(
            self.center.x + x,
            self.center.y + ry * self.lateral + fold_y,
        )
    }
}

fn fold_amount(plastic: f64, elastic: f64, height: f64, axial_strain: f64) -> f64 {
    let t = ((plastic + 0.32 * elastic - 0.06) / 0.38).clamp(0.0, 1.0);
    // Plastic folds persist when elastic compression is released.
    height * 0.17 * (1.0 - axial_strain * 0.28) * t * t * (3.0 - 2.0 * t)
}

struct Edge {
    start: Point,
    end: Point,
    direction: Point,
    length_squared: f64,
}

impl Edge {
    fn new(start: Point, end: Point) -> Self {
        let direction = end.minus(start);
        Self {
            start,
            end,
            direction,
            length_squared: direction.length_squared(),
        }
    }

    fn closest(&self, point: Point) -> Point {
        let fraction =
            (point.minus(self.start).dot(self.direction) / self.length_squared).clamp(0.0, 1.0);
        self.start.plus(self.direction.scale(fraction))
    }
}

#[derive(Default)]
struct Surface {
    points: Vec<Point>,
    edges: Vec<Edge>,
    bands: Vec<Vec<usize>>,
    band_height: f64,
    // Left, right, floor, roof, matching the solver's wall order.
    supports: [Point; 4],
}

impl Surface {
    fn rebuild(
        &mut self,
        shape: &Shape,
        local: &[[f64; 2]],
        indices: &[[u32; 2]],
        band_height: f64,
    ) {
        self.points.clear();
        self.points.extend(
            local
                .iter()
                .map(|&[x, y]| shape.transform(Point::from(x, y))),
        );
        self.supports = [self.points[0]; 4];
        for &point in &self.points[1..] {
            if point.x < self.supports[0].x {
                self.supports[0] = point;
            }
            if point.x > self.supports[1].x {
                self.supports[1] = point;
            }
            if point.y > self.supports[2].y {
                self.supports[2] = point;
            }
            if point.y < self.supports[3].y {
                self.supports[3] = point;
            }
        }
        self.band_height = band_height;
        let top = self.supports[3].y;
        let amount = ((self.supports[2].y - top) / band_height) as usize + 1;
        self.bands.resize_with(amount, Vec::new);
        self.bands.iter_mut().for_each(Vec::clear);
        self.edges.clear();
        for &[from, to] in indices {
            let (start, end) = (self.points[from as usize], self.points[to as usize]);
            let edge = Edge::new(start, end);
            if edge.length_squared <= 1e-24 {
                continue;
            }
            let first = ((start.y.min(end.y) - top) / band_height) as usize;
            let last = ((start.y.max(end.y) - top) / band_height) as usize;
            for band in &mut self.bands[first..=last] {
                band.push(self.edges.len());
            }
            self.edges.push(edge);
        }
    }

    fn span_at(&self, y: f64) -> Option<(f64, f64)> {
        let top = self.supports[3].y;
        if y < top || y > self.supports[2].y {
            return None;
        }
        let band = ((y - top) / self.band_height) as usize;
        let (mut left, mut right) = (f64::INFINITY, f64::NEG_INFINITY);
        for &index in &self.bands[band] {
            let edge = &self.edges[index];
            let (a, b) = (edge.start, edge.end);
            if y < a.y.min(b.y) || y > a.y.max(b.y) {
                continue;
            }
            if a.y == b.y {
                left = left.min(a.x.min(b.x));
                right = right.max(a.x.max(b.x));
            } else {
                let x = a.x + edge.direction.x * (y - a.y) / edge.direction.y;
                left = left.min(x);
                right = right.max(x);
            }
        }
        left.is_finite().then_some((left, right))
    }

    fn horizontal_contact(&self, other: &Self) -> Option<(f64, Point)> {
        // Between adjacent vertex heights both facing edges are linear, so
        // the widest overlap is attained at one of the vertices.
        self.points
            .iter()
            .chain(&other.points)
            .filter_map(|point| {
                let (_, right) = self.span_at(point.y)?;
                let (left, _) = other.span_at(point.y)?;
                Some((right - left, Point::from(right, point.y)))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0))
    }

    fn broad_overlap(&self, other: &Self, padding: f64) -> bool {
        let [left, right, bottom, top] = self.supports;
        let [ol, or, ob, ot] = other.supports;
        left.x <= or.x + padding
            && ol.x <= right.x + padding
            && top.y <= ob.y + padding
            && ot.y <= bottom.y + padding
    }

    fn probe(&self, point: Point, tolerance: f64) -> Option<(Point, Point, f64)> {
        let [left, right, bottom, top] = self.supports;
        if point.x < left.x - tolerance
            || point.x > right.x + tolerance
            || point.y < top.y - tolerance
            || point.y > bottom.y + tolerance
        {
            return None;
        }
        let band = ((point.y - top.y) / self.band_height).floor() as isize;
        let mut inside = false;
        if let Some(edges) = self.bands.get(band as usize) {
            for &index in edges {
                let edge = &self.edges[index];
                let from = edge.start;
                let to_y = edge.end.y;
                if (from.y > point.y) != (to_y > point.y)
                    && point.x < from.x + (point.y - from.y) * edge.direction.x / edge.direction.y
                {
                    inside = !inside;
                }
            }
        }
        let mut best: Option<(Point, &Edge)> = None;
        let mut distance_squared = f64::INFINITY;
        let mut check = |index: usize| {
            let edge = &self.edges[index];
            let closest = edge.closest(point);
            let d2 = closest.minus(point).length_squared();
            if d2 < distance_squared {
                distance_squared = d2;
                best = Some((closest, edge));
            }
        };
        for i in band.saturating_sub(1).max(0) as usize
            ..=((band + 1).min(self.bands.len() as isize - 1) as usize)
        {
            for &index in &self.bands[i] {
                check(index);
            }
        }
        if inside && distance_squared > self.band_height * self.band_height {
            for edge in &self.edges {
                let closest = edge.closest(point);
                let d2 = closest.minus(point).length_squared();
                if d2 < distance_squared {
                    distance_squared = d2;
                    best = Some((closest, edge));
                }
            }
        }
        if !inside && distance_squared > tolerance * tolerance {
            return None;
        }
        let (closest, edge) = best?;
        let direction = if inside { -1.0 } else { 1.0 };
        let distance = distance_squared.sqrt();
        let normal = if distance > 1e-9 {
            point.minus(closest).scale(direction / distance)
        } else {
            Point::from(edge.direction.y, -edge.direction.x).scale(1.0 / edge.length_squared.sqrt())
        };
        Some((
            point.plus(closest).scale(0.5),
            normal,
            -direction * distance,
        ))
    }
}

#[derive(Clone, Copy)]
struct Contact {
    first: usize,
    second: Option<usize>,
    kind: usize,
    point: Point,
    normal: Point,
    depth: f64,
}

type Body = [f64; 6]; // x, y, angle, inverse mass, inverse inertia, fold phase

fn pair_contacts(
    first: usize,
    second: usize,
    surfaces: &[Surface],
    tolerance: f64,
    spacing: f64,
    candidates: &mut Vec<Contact>,
    output: &mut Vec<Contact>,
) {
    let (a, b) = (&surfaces[first], &surfaces[second]);
    if !a.broad_overlap(b, tolerance) {
        return;
    }
    candidates.clear();
    for (source, target, sign) in [(a, b, -1.0), (b, a, 1.0)] {
        let mut sample = |point| {
            if let Some((point, normal, depth)) = target.probe(point, tolerance) {
                candidates.push(Contact {
                    first,
                    second: Some(second),
                    kind: 4,
                    point,
                    normal: normal.scale(sign),
                    depth,
                });
            }
        };
        source.points.iter().copied().for_each(&mut sample);
        for edge in &source.edges {
            if edge.length_squared > 4.0 * tolerance * tolerance {
                sample(edge.start.plus(edge.direction.scale(0.5)));
            }
        }
    }
    let deepest = |first: &&Contact, second: &&Contact| first.depth.total_cmp(&second.depth);
    if let Some(main) = candidates.iter().max_by(deepest) {
        output.push(*main);
        if let Some(other) = candidates
            .iter()
            .filter(|contact| {
                contact.depth >= main.depth.min(0.0)
                    && contact.normal.dot(main.normal) > 0.4
                    && contact.point.minus(main.point).length_squared() >= spacing * spacing
            })
            .max_by(deepest)
        {
            output.push(*other);
        }
    }
}

fn center(body: &Body) -> Point {
    Point::from(body[0], body[1])
}

fn separate(contact: &Contact, bodies: &mut [Body]) {
    if contact.depth <= 0.0 {
        return;
    }
    let first = &bodies[contact.first];
    let arm_a = contact.point.minus(center(first)).cross(contact.normal);
    let mut mass = first[3] + first[4] * arm_a * arm_a;
    let arm_b = contact
        .second
        .map(|index| {
            let body = &bodies[index];
            let arm = contact.point.minus(center(body)).cross(contact.normal);
            mass += body[3] + body[4] * arm * arm;
            arm
        })
        .unwrap_or(0.0);
    let correction = contact.depth * 0.77 / mass;
    let a = &mut bodies[contact.first];
    a[0] -= contact.normal.x * correction * a[3];
    a[1] -= contact.normal.y * correction * a[3];
    a[2] -= arm_a * correction * a[4];
    if let Some(index) = contact.second {
        let b = &mut bodies[index];
        b[0] += contact.normal.x * correction * b[3];
        b[1] += contact.normal.y * correction * b[3];
        b[2] += arm_b * correction * b[4];
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn press_contacts(
    bodies: *mut Body,
    count: usize,
    skin: *const [f64; 2],
    edge_indices: *const [u32; 2],
    offsets: *const [u32; 2],
    contacts_out: *mut [f64; 8],
    output_capacity: usize,
    left: f64,
    right: f64,
    floor: f64,
    roof: f64,
    height: f64,
    axial_strain: f64,
    plastic: f64,
    elastic: f64,
    iterations: usize,
) -> usize {
    let bodies = unsafe { slice::from_raw_parts_mut(bodies, count) };
    let offsets = unsafe { slice::from_raw_parts(offsets, count + 1) };
    let skin = unsafe { slice::from_raw_parts(skin, offsets[count][0] as usize) };
    let edge_indices = unsafe { slice::from_raw_parts(edge_indices, offsets[count][1] as usize) };
    let output = unsafe { slice::from_raw_parts_mut(contacts_out, output_capacity) };
    let sides = [
        (Point::from(-1.0, 0.0), -left),
        (Point::from(1.0, 0.0), right),
        (Point::from(0.0, 1.0), floor),
        (Point::from(0.0, -1.0), -roof),
    ];
    let mut surfaces: Vec<_> = (0..count).map(|_| Surface::default()).collect();
    let mut poses = vec![[0.0, 0.0, f64::NAN]; count];
    let mut candidates = Vec::new();
    let mut contacts = Vec::with_capacity(output_capacity);
    let tolerance = height * 0.004;
    let fold = fold_amount(plastic, elastic, height, axial_strain);
    let lateral = 1.0 + 0.38 * elastic + plastic * 0.32;

    for iteration in 0..=iterations {
        contacts.clear();
        for (i, body) in bodies.iter().enumerate() {
            let pose = [body[0], body[1], body[2]];
            if pose == poses[i] {
                continue;
            }
            poses[i] = pose;
            let (sin, cos) = body[2].sin_cos();
            let shape = Shape {
                center: center(body),
                sin,
                cos,
                axial: 1.0 - axial_strain,
                lateral,
                height,
                fold,
                phase: body[5],
            };
            let [point_start, edge_start] = offsets[i].map(|value| value as usize);
            let [point_end, edge_end] = offsets[i + 1].map(|value| value as usize);
            surfaces[i].rebuild(
                &shape,
                &skin[point_start..point_end],
                &edge_indices[edge_start..edge_end],
                height * 0.03,
            );
        }
        for (i, surface) in surfaces.iter().enumerate() {
            for (kind, &(normal, limit)) in sides.iter().enumerate() {
                let point = surface.supports[kind];
                let depth = point.dot(normal) - limit;
                if depth < -tolerance {
                    continue;
                }
                contacts.push(Contact {
                    first: i,
                    second: None,
                    kind,
                    point,
                    normal,
                    depth,
                });
            }
            for other in i + 1..count {
                pair_contacts(
                    i,
                    other,
                    &surfaces,
                    tolerance,
                    height * 0.055,
                    &mut candidates,
                    &mut contacts,
                );
            }
        }
        if iteration == iterations
            || contacts
                .iter()
                .all(|contact| contact.depth < height * 0.00015)
        {
            break;
        }
        for contact in &contacts {
            separate(contact, bodies);
        }
    }
    write_contacts(output, &contacts);
    contacts.len().min(output_capacity)
}

fn write_contacts(output: &mut [[f64; 8]], contacts: &[Contact]) {
    for (row, contact) in output.iter_mut().zip(contacts) {
        *row = [
            contact.first as f64,
            contact.second.map_or(-1.0, |index| index as f64),
            contact.kind as f64,
            contact.point.x,
            contact.point.y,
            contact.normal.x,
            contact.normal.y,
            contact.depth,
        ];
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn press_pack(
    bodies: *mut Body,
    count: usize,
    skin: *const [f64; 2],
    edge_indices: *const [u32; 2],
    offsets: *const [u32; 2],
    contacts_out: *mut [f64; 8],
    output_capacity: usize,
    apparatus: *const [f64; 4],
    height: f64,
    axial_strain: f64,
    plastic: f64,
    elastic: f64,
) -> usize {
    let bodies = unsafe { slice::from_raw_parts_mut(bodies, count) };
    let offsets = unsafe { slice::from_raw_parts(offsets, count + 1) };
    let skin = unsafe { slice::from_raw_parts(skin, offsets[count][0] as usize) };
    let edge_indices = unsafe { slice::from_raw_parts(edge_indices, offsets[count][1] as usize) };
    let output = unsafe { slice::from_raw_parts_mut(contacts_out, output_capacity) };
    let [center_x, floor, roof, tolerance] = unsafe { *apparatus };
    let fold = fold_amount(plastic, elastic, height, axial_strain);
    let lateral = 1.0 + 0.38 * elastic + plastic * 0.32;

    let mut surfaces = Vec::with_capacity(count);
    for (i, body) in bodies.iter_mut().enumerate() {
        let mut surface = Surface::default();
        let (sin, cos) = body[2].sin_cos();
        let mut shape = Shape {
            center: center(body),
            sin,
            cos,
            axial: 1.0 - axial_strain,
            lateral,
            height,
            fold,
            phase: body[5],
        };
        let [point_start, edge_start] = offsets[i].map(|value| value as usize);
        let [point_end, edge_end] = offsets[i + 1].map(|value| value as usize);
        let rebuild = |surface: &mut Surface, shape: &Shape| {
            surface.rebuild(
                shape,
                &skin[point_start..point_end],
                &edge_indices[edge_start..edge_end],
                height * 0.03,
            );
        };
        rebuild(&mut surface, &shape);
        let shift_y = 0.0_f64
            .max(roof - surface.supports[3].y)
            .min(floor - surface.supports[2].y);
        if shift_y != 0.0 {
            body[1] += shift_y;
            shape.center.y = body[1];
            rebuild(&mut surface, &shape);
        }
        surfaces.push(surface);
    }

    let mut shifts = vec![0.0; count];
    let mut contacts = Vec::with_capacity(output_capacity);
    for i in 1..count {
        let right = &surfaces[i];
        let facing = (0..i)
            .filter_map(|first| {
                let (gap, point) = surfaces[first].horizontal_contact(right)?;
                Some((shifts[first] + gap, first, point))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((shift, first, mut point)) = facing {
            shifts[i] = shift;
            point.x += shifts[first];
            contacts.push(Contact {
                first,
                second: Some(i),
                kind: 4,
                point,
                normal: Point::from(1.0, 0.0),
                depth: 0.0,
            });
        } else {
            shifts[i] = shifts[i - 1] + surfaces[i - 1].supports[1].x - right.supports[0].x;
        }
    }
    let extreme = |side: usize, order: f64| {
        (0..count)
            .min_by(|&a, &b| {
                (order * (surfaces[a].supports[side].x + shifts[a]))
                    .total_cmp(&(order * (surfaces[b].supports[side].x + shifts[b])))
            })
            .unwrap()
    };
    let left = extreme(0, 1.0);
    let right = extreme(1, -1.0);
    let offset = center_x
        - 0.5
            * (surfaces[left].supports[0].x
                + shifts[left]
                + surfaces[right].supports[1].x
                + shifts[right]);
    for contact in &mut contacts {
        contact.point.x += offset;
    }
    for (i, body) in bodies.iter_mut().enumerate() {
        let dx = shifts[i] + offset;
        body[0] += dx;
        for (kind, active, normal) in [
            (0, i == left, Point::from(-1.0, 0.0)),
            (1, i == right, Point::from(1.0, 0.0)),
            (
                2,
                surfaces[i].supports[2].y >= floor - tolerance,
                Point::from(0.0, 1.0),
            ),
            (
                3,
                surfaces[i].supports[3].y <= roof + tolerance,
                Point::from(0.0, -1.0),
            ),
        ] {
            if active {
                let mut point = surfaces[i].supports[kind];
                point.x += dx;
                let depth = match kind {
                    2 => point.y - floor,
                    3 => roof - point.y,
                    _ => 0.0,
                };
                contacts.push(Contact {
                    first: i,
                    second: None,
                    kind,
                    point,
                    normal,
                    depth,
                });
            }
        }
    }
    write_contacts(output, &contacts);
    contacts.len().min(output_capacity)
}
