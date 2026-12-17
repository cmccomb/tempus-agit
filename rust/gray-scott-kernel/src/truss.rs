use std::slice;

fn multiply(nodes: &[[u32; 2]], stiffness: &[[f64; 3]], vector: &[f64], output: &mut [f64]) {
    output.fill(0.0);
    for (&[a, b], &[xx, xy, yy]) in nodes.iter().zip(stiffness) {
        let (a, b) = (a as usize, b as usize);
        let x = vector[a] - vector[b];
        let y = vector[a + 1] - vector[b + 1];
        let fx = xx * x + xy * y;
        let fy = xy * x + yy * y;
        output[a] += fx;
        output[a + 1] += fy;
        output[b] -= fx;
        output[b + 1] -= fy;
    }
}

/// Matrix-free, Jacobi-preconditioned equilibrium for the plane truss. Fixed
/// degrees of freedom retain their input displacement throughout the solve.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn truss_cg(
    nodes: *const [u32; 2],
    stiffness: *const [f64; 3],
    links: usize,
    diagonal: *const f64,
    force: *const f64,
    fixed: *const u8,
    displacement: *mut f64,
    product: *mut f64,
    stats: *mut [f64; 2],
    size: usize,
    limit: usize,
    relative_tolerance: f64,
    load_norm: f64,
) {
    let nodes = unsafe { slice::from_raw_parts(nodes, links) };
    let stiffness = unsafe { slice::from_raw_parts(stiffness, links) };
    let diagonal = unsafe { slice::from_raw_parts(diagonal, size) };
    let force = unsafe { slice::from_raw_parts(force, size) };
    let fixed = unsafe { slice::from_raw_parts(fixed, size) };
    let displacement = unsafe { slice::from_raw_parts_mut(displacement, size) };
    let product = unsafe { slice::from_raw_parts_mut(product, size) };
    let mut residual = vec![0.0; size];
    let mut preconditioned = vec![0.0; size];
    let mut direction = vec![0.0; size];
    let mut inverse = vec![0.0; size];
    let mut norm = 0.0;
    let mut inner = 0.0;
    multiply(nodes, stiffness, displacement, product);
    for i in 0..size {
        if fixed[i] != 0 {
            continue;
        }
        residual[i] = force[i] - product[i];
        inverse[i] = 1.0 / diagonal[i].max(1e-12);
        preconditioned[i] = residual[i] * inverse[i];
        direction[i] = preconditioned[i];
        norm += residual[i] * residual[i];
        inner += residual[i] * preconditioned[i];
    }
    let stopping_norm = norm.max(load_norm);
    for _ in 0..limit {
        if inner <= 1e-22 {
            break;
        }
        multiply(nodes, stiffness, &direction, product);
        let mut curvature = 0.0;
        for i in 0..size {
            if fixed[i] != 0 {
                product[i] = 0.0;
            }
            curvature += direction[i] * product[i];
        }
        if curvature <= 1e-22 {
            break;
        }
        let alpha = inner / curvature;
        norm = 0.0;
        let mut next_inner = 0.0;
        for i in 0..size {
            if fixed[i] != 0 {
                continue;
            }
            displacement[i] += alpha * direction[i];
            residual[i] -= alpha * product[i];
            preconditioned[i] = residual[i] * inverse[i];
            norm += residual[i] * residual[i];
            next_inner += residual[i] * preconditioned[i];
        }
        if norm <= stopping_norm * relative_tolerance {
            break;
        }
        let beta = next_inner / inner;
        for i in 0..size {
            direction[i] = preconditioned[i] + beta * direction[i];
        }
        inner = next_inner;
    }
    multiply(nodes, stiffness, displacement, product);
    unsafe {
        *stats = [norm, stopping_norm];
    }
}

/// Gauss–Seidel length-constraint relaxation for large-displacement truss compression.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn truss_relax(
    endpoints: *const [u32; 2],
    rest: *const f64,
    damage: *const f64,
    strains: *mut f64,
    links: usize,
    x: *mut f64,
    y: *mut f64,
    fixed_x: *const u8,
    fixed_y: *const u8,
    target_x: *const f64,
    target_y: *const f64,
    size: usize,
    iterations: usize,
) {
    let endpoints = unsafe { slice::from_raw_parts(endpoints, links) };
    let rest = unsafe { slice::from_raw_parts(rest, links) };
    let damage = unsafe { slice::from_raw_parts(damage, links) };
    let strains = unsafe { slice::from_raw_parts_mut(strains, links) };
    let x = unsafe { slice::from_raw_parts_mut(x, size) };
    let y = unsafe { slice::from_raw_parts_mut(y, size) };
    let fixed_x = unsafe { slice::from_raw_parts(fixed_x, size) };
    let fixed_y = unsafe { slice::from_raw_parts(fixed_y, size) };
    let target_x = unsafe { slice::from_raw_parts(target_x, size) };
    let target_y = unsafe { slice::from_raw_parts(target_y, size) };
    for _ in 0..iterations {
        for (i, &[a, b]) in endpoints.iter().enumerate() {
            if damage[i] >= 0.999 {
                continue;
            }
            let (a, b) = (a as usize, b as usize);
            let dx = x[b] - x[a];
            let dy = y[b] - y[a];
            let length = (dx * dx + dy * dy).sqrt().max(1e-8);
            strains[i] = (length - rest[i]) / rest[i];
            let stiffness = (1.0 - damage[i]) * if dx != 0.0 && dy != 0.0 { 0.56 } else { 0.72 };
            let correction = stiffness * (length - rest[i]) / length;
            let weight_x = u8::from(fixed_x[a] == 0) + u8::from(fixed_x[b] == 0);
            let weight_y = u8::from(fixed_y[a] == 0) + u8::from(fixed_y[b] == 0);
            if weight_x > 0 {
                let move_x = dx * correction / weight_x as f64;
                if fixed_x[a] == 0 {
                    x[a] += move_x;
                }
                if fixed_x[b] == 0 {
                    x[b] -= move_x;
                }
            }
            if weight_y > 0 {
                let move_y = dy * correction / weight_y as f64;
                if fixed_y[a] == 0 {
                    y[a] += move_y;
                }
                if fixed_y[b] == 0 {
                    y[b] -= move_y;
                }
            }
        }
        for i in 0..size {
            if fixed_x[i] != 0 {
                x[i] = target_x[i];
            }
            if fixed_y[i] != 0 {
                y[i] = target_y[i];
            }
        }
    }
}
