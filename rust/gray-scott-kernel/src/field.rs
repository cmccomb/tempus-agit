use std::{f64::consts::TAU, mem, slice};

// Each entry carries the center index and four neighbors in west/east/north/south order.
// Reflecting faces point to the center; fixed-zero faces point to the extra zero cell.
type Stencil = [u32; 5];

fn laplacian(values: &[f32], entry: &Stencil, center: f64) -> f64 {
    values[entry[1] as usize] as f64
        + values[entry[2] as usize] as f64
        + values[entry[3] as usize] as f64
        + values[entry[4] as usize] as f64
        - 4.0 * center
}

fn face_flux(values: &[f32], entry: &Stencil, center: f64, weights: &[f32; 4]) -> f64 {
    entry[1..]
        .iter()
        .zip(weights)
        .map(|(&neighbor, &weight)| weight as f64 * (values[neighbor as usize] as f64 - center))
        .sum()
}

/// Advances a temperature grid through a batch of steps, leaving the latest values in `current`.
/// Every pointer refers to the matching sized WebAssembly allocation owned by the caller.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn heat_grid(
    current: *mut f32,
    scratch: *mut f32,
    length: usize,
    entries: *const Stencil,
    entry_count: usize,
    tags: *const u8,
    weights: *const [f32; 4],
    rates: *const f32,
    coefficient: f64,
    total_steps: usize,
    start: usize,
    steps: usize,
    weighted: bool,
) {
    let mut current = unsafe { slice::from_raw_parts_mut(current, length) };
    let mut scratch = unsafe { slice::from_raw_parts_mut(scratch, length) };
    let entries = unsafe { slice::from_raw_parts(entries, entry_count) };
    let tags = unsafe { slice::from_raw_parts(tags, length) };
    let weights = unsafe { slice::from_raw_parts(weights, if weighted { entry_count } else { 0 }) };
    let rates = unsafe { slice::from_raw_parts(rates, if weighted { length } else { 0 }) };
    for step in start + 1..=start + steps {
        let phase = step as f64 / total_steps as f64;
        let drive = (if weighted { 2.0 } else { 1.0 } * TAU * phase).sin();
        let warm = if weighted {
            [
                0.08 + 0.92 * drive.max(0.0).powi(2),
                0.08 + 0.92 * (-drive).max(0.0).powi(2),
            ]
        } else {
            [0.14 + 0.86 * drive.powi(2), 0.08]
        };
        for (row, entry) in entries.iter().enumerate() {
            let i = entry[0] as usize;
            let center = current[i] as f64;
            let value = match tags[i] {
                1 => warm[0],
                2 => warm[1],
                _ if weighted => {
                    center + rates[i] as f64 * face_flux(current, entry, center, &weights[row])
                }
                _ => center + coefficient * laplacian(current, entry, center),
            };
            scratch[i] = value.clamp(0.0, 1.0) as f32;
        }
        mem::swap(&mut current, &mut scratch);
    }
    if steps % 2 == 1 {
        scratch.copy_from_slice(current);
    }
}

/// Advances one explicit wave step using fixed-zero or reflecting stencil faces.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wave_grid(
    previous: *const f32,
    current: *const f32,
    next: *mut f32,
    length: usize,
    entries: *const Stencil,
    entry_count: usize,
    source: *const f64,
    damping: *const f64,
    coefficient: f64,
    amplitude: f64,
    weights: *const [f32; 4],
) {
    let previous = unsafe { slice::from_raw_parts(previous, length) };
    let current = unsafe { slice::from_raw_parts(current, length) };
    let next = unsafe { slice::from_raw_parts_mut(next, length) };
    let entries = unsafe { slice::from_raw_parts(entries, entry_count) };
    let source = unsafe { slice::from_raw_parts(source, length) };
    let damping = unsafe { slice::from_raw_parts(damping, length) };
    let weights =
        (!weights.is_null()).then(|| unsafe { slice::from_raw_parts(weights, entry_count) });
    for (row, entry) in entries.iter().enumerate() {
        let i = entry[0] as usize;
        let center = current[i] as f64;
        let prior = previous[i] as f64;
        let flux = match weights {
            Some(weights) => face_flux(current, entry, center, &weights[row]),
            None => laplacian(current, entry, center),
        };
        next[i] = (2.0 * center - prior + coefficient * flux - (center - prior) * damping[i]
            + amplitude * source[i]) as f32;
    }
}

/// Advances one FitzHugh–Nagumo step with a separately supplied stimulus mask.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn fhn_grid(
    u: *const f32,
    v: *const f32,
    next_u: *mut f32,
    next_v: *mut f32,
    length: usize,
    entries: *const Stencil,
    entry_count: usize,
    stimulus: *const u8,
    current: f64,
    diffusion: f64,
) {
    let u = unsafe { slice::from_raw_parts(u, length) };
    let v = unsafe { slice::from_raw_parts(v, length) };
    let next_u = unsafe { slice::from_raw_parts_mut(next_u, length) };
    let next_v = unsafe { slice::from_raw_parts_mut(next_v, length) };
    let entries = unsafe { slice::from_raw_parts(entries, entry_count) };
    let stimulus = unsafe { slice::from_raw_parts(stimulus, length) };
    for entry in entries {
        let i = entry[0] as usize;
        let excitation = u[i] as f64;
        let recovery = v[i] as f64;
        let du = diffusion * laplacian(u, entry, excitation) + excitation
            - excitation * excitation * excitation / 3.0
            - recovery
            + current * stimulus[i] as f64;
        let dv = 0.08 * (excitation + 0.7 - 0.8 * recovery);
        next_u[i] = (excitation + 0.12 * du).clamp(-2.1, 2.1) as f32;
        next_v[i] = (recovery + 0.12 * dv).clamp(-1.5, 1.5) as f32;
    }
}

/// Relaxes the exterior Laplace problem, preserving the supplied conductor and perimeter voltages.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn electric_solve(
    potential: *mut f32,
    solid: *const u8,
    field_x: *mut f32,
    field_y: *mut f32,
    stats: *mut f64,
    columns: usize,
    rows: usize,
    dx: f64,
    dy: f64,
) {
    let length = columns * rows;
    let potential = unsafe { slice::from_raw_parts_mut(potential, length) };
    let solid = unsafe { slice::from_raw_parts(solid, length) };
    let field_x = unsafe { slice::from_raw_parts_mut(field_x, length) };
    let field_y = unsafe { slice::from_raw_parts_mut(field_y, length) };
    let stats = unsafe { slice::from_raw_parts_mut(stats, 2) };
    let sx = 1.0 / (dx * dx);
    let sy = 1.0 / (dy * dy);
    let (horizontal, vertical) = (sx / (2.0 * (sx + sy)), sy / (2.0 * (sx + sy)));
    for iteration in 0..900 {
        let mut maximum: f64 = 0.0;
        for y in 1..rows - 1 {
            for x in 1..columns - 1 {
                let i = y * columns + x;
                if solid[i] != 0 {
                    continue;
                }
                let target = horizontal * (potential[i - 1] as f64 + potential[i + 1] as f64)
                    + vertical * (potential[i - columns] as f64 + potential[i + columns] as f64);
                let old = potential[i] as f64;
                let updated = old + 1.72 * (target - old);
                maximum = maximum.max((updated - old).abs());
                potential[i] = updated as f32;
            }
        }
        stats[0] = (iteration + 1) as f64;
        if iteration > 180 && maximum < 1e-6 {
            break;
        }
    }
    let mut maximum: f64 = 0.0;
    for y in 0..rows {
        for x in 0..columns {
            let i = y * columns + x;
            if solid[i] != 0 {
                continue;
            }
            let west = x.saturating_sub(1);
            let east = (x + 1).min(columns - 1);
            let north = y.saturating_sub(1);
            let south = (y + 1).min(rows - 1);
            field_x[i] = ((potential[y * columns + west] as f64
                - potential[y * columns + east] as f64)
                / ((east - west) as f64 * dx)) as f32;
            field_y[i] = ((potential[north * columns + x] as f64
                - potential[south * columns + x] as f64)
                / ((south - north) as f64 * dy)) as f32;
            let (ex, ey) = (field_x[i] as f64, field_y[i] as f64);
            maximum = maximum.max((ex * ex + ey * ey).sqrt());
        }
    }
    stats[1] = maximum;
}
