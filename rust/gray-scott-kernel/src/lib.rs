use std::mem;
use std::slice;

#[unsafe(no_mangle)]
pub extern "C" fn alloc_f32(length: usize) -> *mut f32 {
    let mut buffer = Vec::<f32>::with_capacity(length);
    let pointer = buffer.as_mut_ptr();
    mem::forget(buffer);
    pointer
}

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

#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc_u32(pointer: *mut u32, length: usize) {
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
    if active[index] == 0 { center } else { field[index] }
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
                - reaction + feed * (1.0 - u);
            let next_v = v + diffusion_v * laplacian(read_v, active, columns, rows, x, y, v)
                + reaction - (feed + kill) * v;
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
