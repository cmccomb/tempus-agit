use std::slice;

fn random01(seed: u32) -> f64 {
    let state = seed.wrapping_add(0x6d2b79f5);
    let mut value = (state ^ state >> 15).wrapping_mul(state | 1);
    value ^= value.wrapping_add((value ^ value >> 7).wrapping_mul(value | 61));
    (value ^ value >> 14) as f64 / 4294967296.0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn foam_exchange(
    labels: *const i32,
    neighbors: *const i32,
    count: usize,
    area: *const u32,
    gas: *mut f64,
    flux: *mut f64,
    bubbles: usize,
    interfaces: *mut [u32; 3],
    seed: u32,
) -> usize {
    let labels = unsafe { slice::from_raw_parts(labels, count) };
    let neighbors = unsafe { slice::from_raw_parts(neighbors, count * 8) };
    let area = unsafe { slice::from_raw_parts(area, bubbles) };
    let gas = unsafe { slice::from_raw_parts_mut(gas, bubbles) };
    let flux = unsafe { slice::from_raw_parts_mut(flux, bubbles) };
    let interfaces = unsafe { slice::from_raw_parts_mut(interfaces, count * 2) };
    flux.fill(0.0);
    let mut written = 0;
    for i in 0..count {
        for &j in &neighbors[8 * i..8 * i + 2] {
            if j < 0 || labels[i] == labels[j as usize] {
                continue;
            }
            let (a, b) = (labels[i] as usize, labels[j as usize] as usize);
            let key = a.min(b) * bubbles + a.max(b);
            if random01(seed ^ (key as u32 + 1).wrapping_mul(11373493)) < 0.17 {
                interfaces[written] = [key as u32, i as u32, j as u32];
                written += 1;
            }
            let flow = 0.185 * (gas[a] / area[a] as f64 - gas[b] / area[b] as f64);
            flux[a] -= flow;
            flux[b] += flow;
        }
    }
    for (amount, change) in gas.iter_mut().zip(flux) {
        *amount += *change;
    }
    written
}

fn foam_random(state: &mut u32) -> f64 {
    *state = state.wrapping_mul(1664525).wrapping_add(1013904223);
    (*state as f64 + 0.5) / 4294967296.0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn foam_relax(
    labels: *mut i32,
    neighbors: *const i32,
    count: usize,
    area: *mut u32,
    gas: *mut f64,
    bubbles: usize,
    rng: *mut u32,
) {
    let labels = unsafe { slice::from_raw_parts_mut(labels, count) };
    let neighbors = unsafe { slice::from_raw_parts(neighbors, count * 8) };
    let area = unsafe { slice::from_raw_parts_mut(area, bubbles) };
    let gas = unsafe { slice::from_raw_parts_mut(gas, bubbles) };
    let rng = unsafe { &mut *rng };
    for _ in 0..count {
        let i = (foam_random(rng) * count as f64) as usize;
        let base = i * 8;
        let j = neighbors[base + (foam_random(rng) * 4.0) as usize];
        if j < 0 {
            continue;
        }
        let (a, b) = (labels[i], labels[j as usize]);
        if a == b {
            continue;
        }
        let (ai, bi) = (a as usize, b as usize);
        let vanishes = area[ai] == 1;
        if vanishes && gas[ai] > 1.7 * 2.2 {
            continue;
        }
        let phases = &neighbors[base..base + 8];
        let same = |site: i32| site >= 0 && labels[site as usize] == a;
        let mut previous = same(phases[7]);
        let mut runs = 0;
        for d in [0, 4, 1, 5, 2, 6, 3, 7] {
            let current = same(phases[d]);
            if current && !previous {
                runs += 1;
            }
            previous = current;
        }
        if runs > 1 {
            continue;
        }
        let mut change = 0.0;
        for (d, &site) in phases.iter().enumerate() {
            if site < 0 {
                continue;
            }
            let phase = labels[site as usize];
            let weight = if d < 4 {
                1.0
            } else {
                1.0 / std::f64::consts::SQRT_2
            };
            change += (i32::from(phase == a) - i32::from(phase == b)) as f64 * weight;
        }
        let gas_cost = if vanishes {
            0.0
        } else {
            -gas[ai] * (-1.0 / area[ai] as f64).ln_1p() - gas[bi] * (1.0 / area[bi] as f64).ln_1p()
        };
        let energy = 0.85 * change + gas_cost;
        if energy > 0.0 && foam_random(rng) > (-energy / 0.34).exp() {
            continue;
        }
        labels[i] = b;
        area[ai] -= 1;
        area[bi] += 1;
        if vanishes {
            gas[bi] += gas[ai];
            gas[ai] = 0.0;
        }
    }
}

#[derive(Clone, Copy)]
struct Arrival {
    time: f64,
    site: usize,
    grain: i32,
    parent: i32,
}

fn push(events: &mut Vec<Arrival>, event: Arrival) {
    let mut i = events.len();
    events.push(event);
    while i > 0 {
        let parent = (i - 1) / 2;
        if events[parent].time <= event.time {
            break;
        }
        events[i] = events[parent];
        i = parent;
    }
    events[i] = event;
}

fn take(events: &mut Vec<Arrival>) -> Option<Arrival> {
    let first = *events.first()?;
    let last = events.pop()?;
    if events.is_empty() {
        return Some(first);
    }
    let mut i = 0;
    while 2 * i + 1 < events.len() {
        let left = 2 * i + 1;
        let right = left + 1;
        let child = if right < events.len() && events[right].time < events[left].time {
            right
        } else {
            left
        };
        if events[child].time >= last.time {
            break;
        }
        events[i] = events[child];
        i = child;
    }
    events[i] = last;
    Some(first)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn solidification_grow(
    neighbors: *const i32,
    depth: *const f64,
    liquidus: *const f64,
    time: *mut f64,
    labels: *mut i32,
    parents: *mut i32,
    count: usize,
    nuclei: *const [f64; 7],
    grain_count: usize,
    moves: *const [f64; 2],
    length_scale: f64,
    mismatch_strength: f64,
) {
    let neighbors = unsafe { slice::from_raw_parts(neighbors, count * 8) };
    let depth = unsafe { slice::from_raw_parts(depth, count) };
    let liquidus = unsafe { slice::from_raw_parts(liquidus, count) };
    let time = unsafe { slice::from_raw_parts_mut(time, count) };
    let labels = unsafe { slice::from_raw_parts_mut(labels, count) };
    let parents = unsafe { slice::from_raw_parts_mut(parents, count) };
    let nuclei = unsafe { slice::from_raw_parts(nuclei, grain_count * 2) };
    let moves = unsafe { slice::from_raw_parts(moves, 8) };
    let mut queue = nuclei[..grain_count]
        .iter()
        .map(|row| Arrival {
            time: row[0],
            site: row[1] as usize,
            grain: row[2] as i32,
            parent: -1,
        })
        .collect::<Vec<_>>();
    labels.fill(-1);
    parents.fill(-1);
    time.fill(f64::INFINITY);
    while let Some(event) = take(&mut queue) {
        let Arrival {
            site,
            grain,
            parent,
            time: arrived,
        } = event;
        if labels[site] >= 0 {
            continue;
        }
        labels[site] = grain;
        parents[site] = parent;
        time[site] = arrived;
        for (edge, &[angle, distance]) in moves.iter().enumerate() {
            let next = neighbors[8 * site + edge];
            if next < 0 || labels[next as usize] >= 0 {
                continue;
            }
            if edge >= 4
                && (neighbors[8 * site + edge - 4] < 0 || neighbors[8 * site + (edge - 3) % 4] < 0)
            {
                continue;
            }
            let next = next as usize;
            let [_, _, _, orientation, lo, hi, columnar] = nuclei[grain as usize + grain_count];
            let alignment = angle - orientation;
            let mobility = if columnar != 0.0 {
                0.036 + 3.2 * alignment.cos().powi(8)
            } else {
                1.0 + 0.13 * (4.0 * alignment).cos()
            };
            let mismatch = (lo - depth[next]).max(depth[next] - hi);
            let phase = (mismatch / 0.055).clamp(0.0, 1.0);
            let band = 1.0 - mismatch_strength * phase * phase * (3.0 - 2.0 * phase);
            let start = liquidus[next];
            let lag = (arrived - start).max(0.0);
            let target = start
                + (lag * lag + 2.0 * (distance * length_scale) / (0.81 * mobility * band)).sqrt();
            push(
                &mut queue,
                Arrival {
                    site: next,
                    grain,
                    parent: site as i32,
                    time: target,
                },
            );
        }
    }
}
