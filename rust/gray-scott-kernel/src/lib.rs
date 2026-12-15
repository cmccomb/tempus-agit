use std::mem;
use std::slice;

#[unsafe(no_mangle)]
pub extern "C" fn alloc_f32(length: usize) -> *mut f32 {
    let mut buffer = Vec::<f32>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    mem::forget(buffer);
    pointer
}

/// Releases an `f32` buffer created by [`alloc_f32`].
///
/// # Safety
///
/// `pointer` and `length` must identify one live allocation from [`alloc_f32`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc_f32(pointer: *mut f32, length: usize) {
    if !pointer.is_null() {
        unsafe { drop(Vec::from_raw_parts(pointer, 0, length)) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc_u8(length: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    mem::forget(buffer);
    pointer
}

/// Releases a `u8` buffer created by [`alloc_u8`].
///
/// # Safety
///
/// `pointer` and `length` must identify one live allocation from [`alloc_u8`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc_u8(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        unsafe { drop(Vec::from_raw_parts(pointer, 0, length)) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc_u32(length: usize) -> *mut u32 {
    let mut buffer = Vec::<u32>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    mem::forget(buffer);
    pointer
}

/// Releases a `u32` buffer created by [`alloc_u32`].
///
/// # Safety
///
/// `pointer` and `length` must identify one live allocation from [`alloc_u32`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc_u32(pointer: *mut u32, length: usize) {
    if !pointer.is_null() {
        unsafe { drop(Vec::from_raw_parts(pointer, 0, length)) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc_f64(length: usize) -> *mut f64 {
    let mut buffer = Vec::<f64>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    mem::forget(buffer);
    pointer
}

/// Releases an `f64` buffer created by [`alloc_f64`].
///
/// # Safety
///
/// `pointer` and `length` must identify one live allocation from [`alloc_f64`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc_f64(pointer: *mut f64, length: usize) {
    if !pointer.is_null() {
        unsafe { drop(Vec::from_raw_parts(pointer, 0, length)) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc_i32(length: usize) -> *mut i32 {
    let mut buffer = Vec::<i32>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    mem::forget(buffer);
    pointer
}

/// Releases an `i32` buffer created by [`alloc_i32`].
///
/// # Safety
///
/// `pointer` and `length` must identify one live allocation from [`alloc_i32`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc_i32(pointer: *mut i32, length: usize) {
    if !pointer.is_null() {
        unsafe { drop(Vec::from_raw_parts(pointer, 0, length)) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc_i8(length: usize) -> *mut i8 {
    let mut buffer = Vec::<i8>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    mem::forget(buffer);
    pointer
}

/// Releases an `i8` buffer created by [`alloc_i8`].
///
/// # Safety
///
/// `pointer` and `length` must identify one live allocation from [`alloc_i8`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc_i8(pointer: *mut i8, length: usize) {
    if !pointer.is_null() {
        unsafe { drop(Vec::from_raw_parts(pointer, 0, length)) };
    }
}

#[inline(always)]
fn neighbor(
    field: &[f32],
    active: &[u8],
    columns: usize,
    rows: usize,
    x: isize,
    y: isize,
    center: f32,
) -> f32 {
    if x < 0 || y < 0 || x >= columns as isize || y >= rows as isize {
        return center;
    }
    let index = y as usize * columns + x as usize;
    if active[index] == 0 {
        center
    } else {
        field[index]
    }
}

#[inline(always)]
fn laplacian(
    field: &[f32],
    active: &[u8],
    columns: usize,
    rows: usize,
    x: usize,
    y: usize,
    center: f32,
) -> f32 {
    let x = x as isize;
    let y = y as isize;
    let cardinal = neighbor(field, active, columns, rows, x - 1, y, center)
        + neighbor(field, active, columns, rows, x + 1, y, center)
        + neighbor(field, active, columns, rows, x, y - 1, center)
        + neighbor(field, active, columns, rows, x, y + 1, center);
    let diagonal = neighbor(field, active, columns, rows, x - 1, y - 1, center)
        + neighbor(field, active, columns, rows, x + 1, y - 1, center)
        + neighbor(field, active, columns, rows, x - 1, y + 1, center)
        + neighbor(field, active, columns, rows, x + 1, y + 1, center);
    cardinal * 0.2 + diagonal * 0.05 - center
}

/// Advances a Gray-Scott field in caller-owned WebAssembly buffers.
///
/// # Safety
///
/// Every pointer must be valid for its declared length. Mutable buffers must
/// be uniquely borrowed for the duration of this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gray_scott_advance(
    u_pointer: *mut f32,
    v_pointer: *mut f32,
    next_u_pointer: *mut f32,
    next_v_pointer: *mut f32,
    active_pointer: *const u8,
    active_indices_pointer: *const u32,
    active_count: usize,
    length: usize,
    columns: usize,
    rows: usize,
    diffusion_u: f32,
    diffusion_v: f32,
    feed: f32,
    kill: f32,
    steps: usize,
) {
    if length == 0 || columns == 0 || rows == 0 || columns * rows != length || steps == 0 {
        return;
    }
    let mut read_u = unsafe { slice::from_raw_parts_mut(u_pointer, length) };
    let mut read_v = unsafe { slice::from_raw_parts_mut(v_pointer, length) };
    let mut write_u = unsafe { slice::from_raw_parts_mut(next_u_pointer, length) };
    let mut write_v = unsafe { slice::from_raw_parts_mut(next_v_pointer, length) };
    let active = unsafe { slice::from_raw_parts(active_pointer, length) };
    let active_indices = unsafe { slice::from_raw_parts(active_indices_pointer, active_count) };

    for _ in 0..steps {
        for &active_index in active_indices {
            let index = active_index as usize;
            let y = index / columns;
            let x = index - y * columns;
            let u = read_u[index];
            let v = read_v[index];
            let reaction = u * v * v;
            let next_u = u + diffusion_u * laplacian(read_u, active, columns, rows, x, y, u)
                - reaction
                + feed * (1.0 - u);
            let next_v =
                v + diffusion_v * laplacian(read_v, active, columns, rows, x, y, v) + reaction
                    - (feed + kill) * v;
            write_u[index] = next_u.clamp(0.0, 1.25);
            write_v[index] = next_v.clamp(0.0, 1.25);
        }
        mem::swap(&mut read_u, &mut write_u);
        mem::swap(&mut read_v, &mut write_v);
    }

    if read_u.as_ptr() != u_pointer {
        write_u.copy_from_slice(read_u);
        write_v.copy_from_slice(read_v);
    }
}

#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn soft_multiply(
    offsets: &[u32],
    columns: &[u32],
    values: &[f64],
    link_upper: &[u32],
    link_lower: &[u32],
    link_stiffness: &[f64],
    link_damage: &[f64],
    input: &[f64],
    output: &mut [f64],
) {
    for row in 0..input.len() {
        let mut result = 0.0;
        for cursor in offsets[row] as usize..offsets[row + 1] as usize {
            result += values[cursor] * input[columns[cursor] as usize];
        }
        output[row] = result;
    }
    for link in 0..link_upper.len() {
        let upper = 2 * link_upper[link] as usize;
        let lower = 2 * link_lower[link] as usize;
        let stiffness = link_stiffness[link] * (1.0 - link_damage[link]);
        let traction_x = stiffness * 0.45 * (input[lower] - input[upper]);
        let traction_y = stiffness * (input[lower + 1] - input[upper + 1]);
        output[upper] -= traction_x;
        output[lower] += traction_x;
        output[upper + 1] -= traction_y;
        output[lower + 1] += traction_y;
    }
}

/// Initializes one preconditioned conjugate-gradient equilibrium. The caller
/// owns every buffer, which lets JavaScript retain a bounded solver workspace
/// across fracture load steps and yield between iteration chunks.
///
/// # Safety
///
/// All pointers must reference valid buffers of the lengths implied by
/// `size`, `nonzero_count`, and `link_count`. Writable buffers must not
/// overlap any readable buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn soft_cg_begin(
    offsets_pointer: *const u32,
    columns_pointer: *const u32,
    values_pointer: *const f64,
    nonzero_count: usize,
    diagonal_pointer: *const f64,
    link_upper_pointer: *const u32,
    link_lower_pointer: *const u32,
    link_stiffness_pointer: *const f64,
    link_damage_pointer: *const f64,
    link_count: usize,
    dofs_pointer: *const u8,
    prescribed_pointer: *const f64,
    force_pointer: *const f64,
    u_pointer: *mut f64,
    residual_pointer: *mut f64,
    direction_pointer: *mut f64,
    inverse_pointer: *mut f64,
    product_pointer: *mut f64,
    stats_pointer: *mut f64,
    size: usize,
    load: f64,
) {
    if size == 0 {
        return;
    }
    let offsets = unsafe { slice::from_raw_parts(offsets_pointer, size + 1) };
    let columns = unsafe { slice::from_raw_parts(columns_pointer, nonzero_count) };
    let values = unsafe { slice::from_raw_parts(values_pointer, nonzero_count) };
    let diagonal = unsafe { slice::from_raw_parts(diagonal_pointer, size) };
    let link_upper = unsafe { slice::from_raw_parts(link_upper_pointer, link_count) };
    let link_lower = unsafe { slice::from_raw_parts(link_lower_pointer, link_count) };
    let link_stiffness = unsafe { slice::from_raw_parts(link_stiffness_pointer, link_count) };
    let link_damage = unsafe { slice::from_raw_parts(link_damage_pointer, link_count) };
    let dofs = unsafe { slice::from_raw_parts(dofs_pointer, size) };
    let prescribed = unsafe { slice::from_raw_parts(prescribed_pointer, size) };
    let force = unsafe { slice::from_raw_parts(force_pointer, size) };
    let u = unsafe { slice::from_raw_parts_mut(u_pointer, size) };
    let residual = unsafe { slice::from_raw_parts_mut(residual_pointer, size) };
    let direction = unsafe { slice::from_raw_parts_mut(direction_pointer, size) };
    let inverse = unsafe { slice::from_raw_parts_mut(inverse_pointer, size) };
    let product = unsafe { slice::from_raw_parts_mut(product_pointer, size) };
    let stats = unsafe { slice::from_raw_parts_mut(stats_pointer, 4) };

    for index in 0..size {
        if dofs[index] != 0 {
            u[index] = prescribed[index] * load;
        }
        inverse[index] = diagonal[index];
    }
    for link in 0..link_count {
        let stiffness = link_stiffness[link] * (1.0 - link_damage[link]);
        for node in [link_upper[link] as usize, link_lower[link] as usize] {
            inverse[2 * node] += stiffness * 0.45;
            inverse[2 * node + 1] += stiffness;
        }
    }
    soft_multiply(
        offsets,
        columns,
        values,
        link_upper,
        link_lower,
        link_stiffness,
        link_damage,
        u,
        product,
    );
    let mut norm = 0.0;
    for index in 0..size {
        inverse[index] = if dofs[index] != 0 {
            0.0
        } else {
            1.0 / inverse[index]
        };
        residual[index] = if dofs[index] != 0 {
            0.0
        } else {
            force[index] * load - product[index]
        };
        direction[index] = residual[index] * inverse[index];
        norm += direction[index] * residual[index];
    }
    stats[0] = norm;
    stats[1] = norm;
    stats[2] = f64::max(1e-13, norm * 1e-10);
    stats[3] = 0.0;
}

/// Advances a bounded chunk of a previously initialized soft-structure solve.
/// Returns one after convergence, loss of positive curvature, or the global
/// iteration budget has been reached.
///
/// # Safety
///
/// The pointers must reference the same valid, non-overlapping buffers used to
/// initialize the solve and remain allocated until this call returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn soft_cg_iterate(
    offsets_pointer: *const u32,
    columns_pointer: *const u32,
    values_pointer: *const f64,
    nonzero_count: usize,
    link_upper_pointer: *const u32,
    link_lower_pointer: *const u32,
    link_stiffness_pointer: *const f64,
    link_damage_pointer: *const f64,
    link_count: usize,
    dofs_pointer: *const u8,
    u_pointer: *mut f64,
    residual_pointer: *mut f64,
    direction_pointer: *mut f64,
    inverse_pointer: *const f64,
    product_pointer: *mut f64,
    stats_pointer: *mut f64,
    size: usize,
    maximum_iterations: usize,
    chunk_iterations: usize,
) -> i32 {
    if size == 0 {
        return 1;
    }
    let offsets = unsafe { slice::from_raw_parts(offsets_pointer, size + 1) };
    let columns = unsafe { slice::from_raw_parts(columns_pointer, nonzero_count) };
    let values = unsafe { slice::from_raw_parts(values_pointer, nonzero_count) };
    let link_upper = unsafe { slice::from_raw_parts(link_upper_pointer, link_count) };
    let link_lower = unsafe { slice::from_raw_parts(link_lower_pointer, link_count) };
    let link_stiffness = unsafe { slice::from_raw_parts(link_stiffness_pointer, link_count) };
    let link_damage = unsafe { slice::from_raw_parts(link_damage_pointer, link_count) };
    let dofs = unsafe { slice::from_raw_parts(dofs_pointer, size) };
    let u = unsafe { slice::from_raw_parts_mut(u_pointer, size) };
    let residual = unsafe { slice::from_raw_parts_mut(residual_pointer, size) };
    let direction = unsafe { slice::from_raw_parts_mut(direction_pointer, size) };
    let inverse = unsafe { slice::from_raw_parts(inverse_pointer, size) };
    let product = unsafe { slice::from_raw_parts_mut(product_pointer, size) };
    let stats = unsafe { slice::from_raw_parts_mut(stats_pointer, 4) };

    let mut norm = stats[0];
    let tolerance = stats[2];
    let mut iteration = stats[3] as usize;
    let stop = usize::min(maximum_iterations, iteration + chunk_iterations);
    while iteration < stop && norm > tolerance {
        soft_multiply(
            offsets,
            columns,
            values,
            link_upper,
            link_lower,
            link_stiffness,
            link_damage,
            direction,
            product,
        );
        let mut curvature = 0.0;
        for index in 0..size {
            curvature += direction[index] * product[index];
        }
        if curvature <= 1e-16 {
            stats[3] = maximum_iterations as f64;
            return 1;
        }
        let scale = norm / curvature;
        let mut updated = 0.0;
        for index in 0..size {
            u[index] += scale * direction[index];
            if dofs[index] == 0 {
                residual[index] -= scale * product[index];
                updated += residual[index] * residual[index] * inverse[index];
            }
        }
        let ratio = updated / norm;
        for index in 0..size {
            direction[index] = residual[index] * inverse[index] + ratio * direction[index];
        }
        norm = updated;
        iteration += 1;
    }
    stats[0] = norm;
    stats[3] = iteration as f64;
    i32::from(iteration >= maximum_iterations || norm <= tolerance)
}

const LBM_EX: [i32; 9] = [0, 1, 0, -1, 0, 1, -1, -1, 1];
const LBM_EY: [i32; 9] = [0, 0, 1, 0, -1, 1, 1, -1, -1];
const LBM_WEIGHT: [f32; 9] = [
    4.0 / 9.0,
    1.0 / 9.0,
    1.0 / 9.0,
    1.0 / 9.0,
    1.0 / 9.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
    1.0 / 36.0,
];
const LBM_OPPOSITE: [usize; 9] = [0, 3, 4, 1, 2, 7, 8, 5, 6];

#[inline(always)]
fn lbm_equilibrium(direction: usize, density: f32, velocity_x: f32, velocity_y: f32) -> f32 {
    let eu = LBM_EX[direction] as f32 * velocity_x + LBM_EY[direction] as f32 * velocity_y;
    let velocity_2 = velocity_x * velocity_x + velocity_y * velocity_y;
    LBM_WEIGHT[direction] * density * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * velocity_2)
}

#[inline(always)]
fn smoothstep(start: f32, end: f32, value: f32) -> f32 {
    let amount = ((value - start) / (end - start)).clamp(0.0, 1.0);
    amount * amount * (3.0 - 2.0 * amount)
}

#[inline(always)]
fn cell_on_edge(x: usize, y: usize, edge: i32, columns: usize, rows: usize) -> bool {
    match edge {
        0 => y == 0,
        1 => x == columns - 1,
        2 => y == rows - 1,
        _ => x == 0,
    }
}

#[inline(always)]
fn edge_cell(edge: i32, offset: usize, inset: usize, columns: usize, rows: usize) -> usize {
    match edge {
        0 => inset * columns + offset,
        2 => (rows - 1 - inset) * columns + offset,
        3 => offset * columns + inset,
        _ => offset * columns + columns - 1 - inset,
    }
}

#[allow(clippy::too_many_arguments)]
fn lbm_collision(
    populations: &[f32],
    post_collision: &mut [f32],
    velocity_x: &mut [f32],
    velocity_y: &mut [f32],
    density_field: &mut [f32],
    fluid: &[u8],
    columns: usize,
    rows: usize,
    relaxation_time: f32,
    inlet: &[u8],
    imposed_velocity: impl Fn(usize, usize) -> (f32, f32),
) {
    for y in 0..rows {
        for x in 0..columns {
            let cell = y * columns + x;
            if fluid[cell] == 0 {
                continue;
            }
            let mut density = 0.0;
            let mut momentum_x = 0.0;
            let mut momentum_y = 0.0;
            for direction in 0..9 {
                let population = populations[cell * 9 + direction];
                density += population;
                momentum_x += population * LBM_EX[direction] as f32;
                momentum_y += population * LBM_EY[direction] as f32;
            }
            density = density.max(0.25);
            let (mut ux, mut uy) = (momentum_x / density, momentum_y / density);
            if inlet[cell] != 0 {
                (ux, uy) = imposed_velocity(x, y);
                density = 1.0;
            }
            density_field[cell] = density;
            velocity_x[cell] = ux;
            velocity_y[cell] = uy;
            for direction in 0..9 {
                let index = cell * 9 + direction;
                let equilibrium = lbm_equilibrium(direction, density, ux, uy);
                post_collision[index] =
                    populations[index] - (populations[index] - equilibrium) / relaxation_time;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn lbm_stream(
    post_collision: &[f32],
    next: &mut [f32],
    fluid: &[u8],
    open: &[u8],
    columns: usize,
    rows: usize,
    periodic_x: bool,
    periodic_y: bool,
) {
    next.fill(0.0);
    for y in 0..rows {
        for x in 0..columns {
            let cell = y * columns + x;
            if fluid[cell] == 0 {
                continue;
            }
            for direction in 0..9 {
                let mut next_x = x as i32 + LBM_EX[direction];
                let mut next_y = y as i32 + LBM_EY[direction];
                if periodic_x {
                    if next_x < 0 {
                        next_x = columns as i32 - 1;
                    }
                    if next_x >= columns as i32 {
                        next_x = 0;
                    }
                }
                if periodic_y {
                    if next_y < 0 {
                        next_y = rows as i32 - 1;
                    }
                    if next_y >= rows as i32 {
                        next_y = 0;
                    }
                }
                let outside =
                    next_x < 0 || next_x >= columns as i32 || next_y < 0 || next_y >= rows as i32;
                let population = post_collision[cell * 9 + direction];
                if outside && open[cell] != 0 {
                    continue;
                }
                if outside {
                    next[cell * 9 + LBM_OPPOSITE[direction]] += population;
                    continue;
                }
                let neighbor = next_y as usize * columns + next_x as usize;
                if fluid[neighbor] == 0 {
                    next[cell * 9 + LBM_OPPOSITE[direction]] += population;
                } else {
                    next[neighbor * 9 + direction] += population;
                }
            }
        }
    }
}

/// Advances the seeded external-flow D2Q9 model entirely in WASM.
///
/// # Safety
///
/// Population buffers must contain `columns * rows * 9` elements. Scalar and
/// mask buffers must contain `columns * rows` elements and mutable buffers
/// must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lbm_advance_external(
    populations_pointer: *mut f32,
    next_pointer: *mut f32,
    post_pointer: *mut f32,
    velocity_x_pointer: *mut f32,
    velocity_y_pointer: *mut f32,
    density_pointer: *mut f32,
    fluid_pointer: *const u8,
    inlet_pointer: *mut u8,
    open_pointer: *mut u8,
    columns: usize,
    rows: usize,
    start_step: usize,
    steps: usize,
    relaxation_time: f32,
    maximum_inlet_velocity: f32,
    inlet_edge: i32,
    outlet_edge: i32,
    propagation_x: i32,
    propagation_y: i32,
    periodic_x: i32,
    periodic_y: i32,
) {
    let count = columns * rows;
    let population_count = count * 9;
    let mut populations =
        unsafe { slice::from_raw_parts_mut(populations_pointer, population_count) };
    let mut next = unsafe { slice::from_raw_parts_mut(next_pointer, population_count) };
    let post = unsafe { slice::from_raw_parts_mut(post_pointer, population_count) };
    let velocity_x = unsafe { slice::from_raw_parts_mut(velocity_x_pointer, count) };
    let velocity_y = unsafe { slice::from_raw_parts_mut(velocity_y_pointer, count) };
    let density = unsafe { slice::from_raw_parts_mut(density_pointer, count) };
    let fluid = unsafe { slice::from_raw_parts(fluid_pointer, count) };
    let inlet = unsafe { slice::from_raw_parts_mut(inlet_pointer, count) };
    let open = unsafe { slice::from_raw_parts_mut(open_pointer, count) };
    for cell in 0..count {
        let x = cell % columns;
        let y = cell / columns;
        inlet[cell] = u8::from(cell_on_edge(x, y, inlet_edge, columns, rows));
        open[cell] = u8::from(inlet[cell] != 0 || cell_on_edge(x, y, outlet_edge, columns, rows));
    }
    let transverse_span = if propagation_y != 0 { columns } else { rows };
    for local_step in 0..steps {
        let step = start_step + local_step;
        let ramp = smoothstep(0.0, 650.0, step as f32);
        let speed = maximum_inlet_velocity * ramp;
        let tangent_x = propagation_y as f32;
        let tangent_y = -propagation_x as f32;
        let imposed = |x: usize, y: usize| {
            let transverse = if propagation_y != 0 {
                x as f32 / columns as f32
            } else {
                y as f32 / rows as f32
            };
            let perturbation = ramp
                * (0.0045 * (transverse * std::f32::consts::TAU * 3.0 + step as f32 * 0.035).sin()
                    + 0.002
                        * (transverse * std::f32::consts::TAU * 7.0 - step as f32 * 0.019).sin());
            (
                propagation_x as f32 * speed + tangent_x * perturbation,
                propagation_y as f32 * speed + tangent_y * perturbation,
            )
        };
        lbm_collision(
            populations,
            post,
            velocity_x,
            velocity_y,
            density,
            fluid,
            columns,
            rows,
            relaxation_time,
            inlet,
            imposed,
        );
        lbm_stream(
            post,
            next,
            fluid,
            open,
            columns,
            rows,
            periodic_x != 0,
            periodic_y != 0,
        );
        for offset in 0..transverse_span {
            let inlet_cell = edge_cell(inlet_edge, offset, 0, columns, rows);
            let x = inlet_cell % columns;
            let y = inlet_cell / columns;
            let (ux, uy) = imposed(x, y);
            for direction in 0..9 {
                next[inlet_cell * 9 + direction] = lbm_equilibrium(direction, 1.0, ux, uy);
            }
            let outlet_cell = edge_cell(outlet_edge, offset, 0, columns, rows);
            let source_cell = edge_cell(outlet_edge, offset, 1, columns, rows);
            for direction in 0..9 {
                next[outlet_cell * 9 + direction] = next[source_cell * 9 + direction];
            }
        }
        mem::swap(&mut populations, &mut next);
    }
    if populations.as_ptr() != populations_pointer {
        next.copy_from_slice(populations);
    }
}

/// Advances the internal manifold D2Q9 model entirely in WASM.
///
/// # Safety
///
/// Population buffers must contain `columns * rows * 9` elements. Scalar and
/// mask buffers must contain `columns * rows` elements and mutable buffers
/// must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lbm_advance_internal(
    populations_pointer: *mut f32,
    next_pointer: *mut f32,
    post_pointer: *mut f32,
    velocity_x_pointer: *mut f32,
    velocity_y_pointer: *mut f32,
    density_pointer: *mut f32,
    active_pointer: *const u8,
    inlet_pointer: *const u8,
    outlet_pointer: *const u8,
    open_pointer: *mut u8,
    columns: usize,
    rows: usize,
    start_step: usize,
    steps: usize,
    relaxation_time: f32,
    maximum_inlet_velocity: f32,
) {
    let count = columns * rows;
    let population_count = count * 9;
    let mut populations =
        unsafe { slice::from_raw_parts_mut(populations_pointer, population_count) };
    let mut next = unsafe { slice::from_raw_parts_mut(next_pointer, population_count) };
    let post = unsafe { slice::from_raw_parts_mut(post_pointer, population_count) };
    let velocity_x = unsafe { slice::from_raw_parts_mut(velocity_x_pointer, count) };
    let velocity_y = unsafe { slice::from_raw_parts_mut(velocity_y_pointer, count) };
    let density = unsafe { slice::from_raw_parts_mut(density_pointer, count) };
    let active = unsafe { slice::from_raw_parts(active_pointer, count) };
    let inlet = unsafe { slice::from_raw_parts(inlet_pointer, count) };
    let outlet = unsafe { slice::from_raw_parts(outlet_pointer, count) };
    let open = unsafe { slice::from_raw_parts_mut(open_pointer, count) };
    for cell in 0..count {
        open[cell] = u8::from(inlet[cell] != 0 || outlet[cell] != 0);
    }
    for local_step in 0..steps {
        let step = start_step + local_step;
        let speed = maximum_inlet_velocity * smoothstep(0.0, 600.0, step as f32);
        lbm_collision(
            populations,
            post,
            velocity_x,
            velocity_y,
            density,
            active,
            columns,
            rows,
            relaxation_time,
            inlet,
            |_x, _y| (0.0, speed),
        );
        lbm_stream(post, next, active, open, columns, rows, false, false);
        for cell in 0..count {
            if inlet[cell] != 0 {
                for direction in 0..9 {
                    next[cell * 9 + direction] = lbm_equilibrium(direction, 1.0, 0.0, speed);
                }
            } else if outlet[cell] != 0 {
                let source = cell - columns;
                for direction in 0..9 {
                    next[cell * 9 + direction] = next[source * 9 + direction];
                }
            }
        }
        mem::swap(&mut populations, &mut next);
    }
    if populations.as_ptr() != populations_pointer {
        next.copy_from_slice(populations);
    }
}

/// Builds div(M) and performs the fixed-iteration SOR scalar-potential solve.
///
/// # Safety
///
/// Grid buffers must contain `columns * rows` elements. `spins_pointer` must
/// contain `spin_count` elements and mutable buffers must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn magnetic_solve(
    material_index_pointer: *const i32,
    spins_pointer: *const i8,
    spin_count: usize,
    magnetization_pointer: *mut f64,
    source_pointer: *mut f64,
    potential_pointer: *mut f64,
    columns: usize,
    rows: usize,
    omega: f64,
    iterations: usize,
) {
    let count = columns * rows;
    let material_index = unsafe { slice::from_raw_parts(material_index_pointer, count) };
    let spins = unsafe { slice::from_raw_parts(spins_pointer, spin_count) };
    let magnetization = unsafe { slice::from_raw_parts_mut(magnetization_pointer, count) };
    let source = unsafe { slice::from_raw_parts_mut(source_pointer, count) };
    let potential = unsafe { slice::from_raw_parts_mut(potential_pointer, count) };
    for index in 0..count {
        let material = material_index[index];
        magnetization[index] = if material >= 0 {
            spins[material as usize] as f64
        } else {
            0.0
        };
    }
    source.fill(0.0);
    for row in 1..rows - 1 {
        for column in 1..columns - 1 {
            let index = row * columns + column;
            source[index] = 0.5 * (magnetization[index + 1] - magnetization[index - 1]);
        }
    }
    for _ in 0..iterations {
        for row in 1..rows - 1 {
            for column in 1..columns - 1 {
                let index = row * columns + column;
                let relaxed = 0.25
                    * (potential[index - 1]
                        + potential[index + 1]
                        + potential[index - columns]
                        + potential[index + columns]
                        - source[index]);
                potential[index] += omega * (relaxed - potential[index]);
            }
        }
    }
}

/// Recovers the magnetic field and the diagnostics used by telemetry.
///
/// # Safety
///
/// Grid buffers must contain `columns * rows` elements, the metrics buffer
/// must contain eight elements, and mutable buffers must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn magnetic_measure(
    solid_pointer: *const u8,
    source_pointer: *const f64,
    potential_pointer: *const f64,
    field_x_pointer: *mut f64,
    field_y_pointer: *mut f64,
    metrics_pointer: *mut f64,
    columns: usize,
    rows: usize,
) {
    let count = columns * rows;
    let solid = unsafe { slice::from_raw_parts(solid_pointer, count) };
    let source = unsafe { slice::from_raw_parts(source_pointer, count) };
    let potential = unsafe { slice::from_raw_parts(potential_pointer, count) };
    let field_x = unsafe { slice::from_raw_parts_mut(field_x_pointer, count) };
    let field_y = unsafe { slice::from_raw_parts_mut(field_y_pointer, count) };
    let metrics = unsafe { slice::from_raw_parts_mut(metrics_pointer, 8) };
    field_x.fill(0.0);
    field_y.fill(0.0);
    let mut net_source = 0.0;
    let mut source_moment_x = 0.0;
    let mut maximum_potential: f64 = 0.0;
    let mut maximum_field: f64 = 0.0;
    let mut residual_sum = 0.0;
    let mut residual_count = 0_usize;
    let mut near_sum = 0.0;
    let mut near_count = 0_usize;
    let mut far_sum = 0.0;
    let mut far_count = 0_usize;
    for row in 1..rows - 1 {
        for column in 1..columns - 1 {
            let index = row * columns + column;
            net_source += source[index];
            source_moment_x += source[index] * (column as f64 + 0.5 - columns as f64 * 0.5);
            maximum_potential = maximum_potential.max(potential[index].abs());
            let hx = -0.5 * (potential[index + 1] - potential[index - 1]);
            let hy = -0.5 * (potential[index + columns] - potential[index - columns]);
            field_x[index] = if solid[index] != 0 { 0.0 } else { hx };
            field_y[index] = if solid[index] != 0 { 0.0 } else { hy };
            if solid[index] != 0 {
                continue;
            }
            let magnitude = hx.hypot(hy);
            maximum_field = maximum_field.max(magnitude);
            let adjacent = solid[index - 1] != 0
                || solid[index + 1] != 0
                || solid[index - columns] != 0
                || solid[index + columns] != 0;
            if adjacent {
                near_sum += magnitude;
                near_count += 1;
            }
            if column < 8 || column >= columns - 8 || row < 8 || row >= rows - 8 {
                far_sum += magnitude;
                far_count += 1;
            }
            if !adjacent && source[index].abs() < 1e-12 {
                residual_sum += (potential[index - 1]
                    + potential[index + 1]
                    + potential[index - columns]
                    + potential[index + columns]
                    - 4.0 * potential[index])
                    .abs();
                residual_count += 1;
            }
        }
    }
    metrics[0] = net_source;
    metrics[1] = source_moment_x;
    metrics[2] = maximum_potential;
    metrics[3] = maximum_field;
    metrics[4] = residual_sum / usize::max(1, residual_count) as f64;
    metrics[5] = near_sum / usize::max(1, near_count) as f64;
    metrics[6] = far_sum / usize::max(1, far_count) as f64;
    metrics[7] = 1.0;
}
