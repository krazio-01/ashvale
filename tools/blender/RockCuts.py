import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from Geometry import canonical_triangles, to_gltf
from ModelBuild import decimate, mesh_corners, mesh_positions, read_image, sample_image

SOURCE_WELD_DISTANCE = 1e-5
SOURCE_SMOOTH_PASSES = 1
RIM_ERODE_RINGS = 2
BEND_BLEND_METRES = 0.6
SIDE_ROUGHNESS = 0.12
ROUGHNESS_FREQUENCY = 7.0
LUMINANCE_PERCENTILES = (5, 95)
LUMINANCE_WEIGHTS = np.array([0.2126, 0.7152, 0.0722])
SOURCE_SMOOTH_FACTOR = 0.5
DECIMATED_WELD_DISTANCE = 1e-3
DEGENERATE_AREA = 1e-5
FINAL_WELD_DISTANCE = 1e-4
MANIFOLD_PASSES = 3
TOP_SNAP_METRES = 0.08
WELD_DEGENERATE_AREA = 1e-9
SLIVER_PASSES = 100
RAY_INSET = 1e-4
PLANE_TOLERANCE = 1e-4
BACK_MARGIN_METRES = 0.25
CAP_FOLD_SHARE = 0.02
ISLAND_AREA_SHARE = 0.15
MAXIMUM_FIT_SPAN = 0.3
FRONT_FACING = 0.2
UP_FACING = 0.998
TOP_BAND_METRES = 0.1
UNBOUNDED_METRES = 1000.0
MEDIAN_SHARE = 0.5
SINE_PAIRS = 3
HEX_COLOUR_DIGITS = 2
DECIMALS = 4
WELD_DECIMALS = 6

PREPARED_SOURCES = {}
LUMINANCE_ATTRIBUTE = "luma"


def smoothstep(low, high, values):
    t = np.clip((values - low) / (high - low), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def triangle_geometry(positions, faces):
    corners = positions[faces]
    crosses = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    doubled = np.linalg.norm(crosses, axis=1)
    return corners.mean(axis=1), crosses / np.maximum(doubled, 1e-12)[:, None], doubled / 2


def area_percentile(values, areas, share):
    order = np.argsort(values)
    cumulative = np.cumsum(areas[order])
    return values[order][min(np.searchsorted(cumulative, share * cumulative[-1]), len(values) - 1)]


def vertex_islands(vertex_count, faces):
    edges = faces if faces.shape[1] == 2 else np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]]])
    graph = coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(vertex_count, vertex_count))
    return connected_components(graph, directed=False)[1]


def prepared_source(path, index):
    key = (path, index)
    if key in PREPARED_SOURCES:
        return PREPARED_SOURCES[key]
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [obj for obj in bpy.data.objects if obj not in before]
    source = [obj for obj in imported if obj.type == "MESH"][index]
    shell = bmesh.new()
    shell.from_mesh(source.data)
    shell.transform(source.matrix_world)
    materials = [slot.material for slot in source.material_slots if slot.material is not None]
    images = [node.image for material in materials for node in material.node_tree.nodes if node.type == "TEX_IMAGE"]
    meshes = [obj.data for obj in imported if obj.type == "MESH"]
    for obj in imported:
        bpy.data.objects.remove(obj)
    for mesh in meshes:
        bpy.data.meshes.remove(mesh)
    for material in materials:
        bpy.data.materials.remove(material)
    for image in images:
        bpy.data.images.remove(image)
    bmesh.ops.remove_doubles(shell, verts=shell.verts, dist=SOURCE_WELD_DISTANCE)
    is_open = any(edge.is_boundary for edge in shell.edges)
    uv_layer = shell.loops.layers.uv.active
    if is_open:
        for _ in range(RIM_ERODE_RINGS):
            rim = {vertex for edge in shell.edges if edge.is_boundary for vertex in edge.verts}
            bmesh.ops.delete(shell, geom=list({face for vertex in rim for face in vertex.link_faces}), context="FACES")
            bmesh.ops.delete(shell, geom=[vertex for vertex in shell.verts if not vertex.link_faces], context="VERTS")
        for _ in range(SOURCE_SMOOTH_PASSES):
            bmesh.ops.smooth_vert(
                shell, verts=shell.verts, factor=SOURCE_SMOOTH_FACTOR, use_axis_x=True, use_axis_y=True, use_axis_z=True
            )
    bmesh.ops.triangulate(shell, faces=shell.faces[:])
    shell.verts.index_update()
    positions = np.array([tuple(vertex.co) for vertex in shell.verts], dtype=np.float64)
    faces = np.array([[vertex.index for vertex in face.verts] for face in shell.faces], dtype=np.int64)
    uvs = np.array([tuple(vertex.link_loops[0][uv_layer].uv) for vertex in shell.verts])
    shell.free()
    luminance = source_luminance(path, uvs)
    if is_open:
        _, normals, areas = triangle_geometry(positions, faces)
        mean = (normals * areas[:, None]).sum(axis=0)
        positions = positions @ x_rotation(math.atan2(mean[2], -mean[1]))
    positions[:, 0] -= (positions[:, 0].min() + positions[:, 0].max()) / 2
    PREPARED_SOURCES[key] = (positions, faces, is_open, luminance)
    return PREPARED_SOURCES[key]


def source_luminance(path, uvs):
    folder = Path(path).parent / "textures"
    pixels = read_image(next(folder.glob("*_diff_1k.jpg")))
    luminance = sample_image(pixels, uvs)[:, :3] @ LUMINANCE_WEIGHTS
    low, high = np.percentile(luminance, LUMINANCE_PERCENTILES)
    return np.clip((luminance - low) / max(high - low, 1e-6), 0.0, 1.0)


def x_rotation(angle):
    return np.array([[1, 0, 0], [0, math.cos(angle), math.sin(angle)], [0, -math.sin(angle), math.cos(angle)]])


def z_rotation(angle):
    return np.array([[math.cos(angle), math.sin(angle), 0], [-math.sin(angle), math.cos(angle), 0], [0, 0, 1]])


def bend_about_vertical(positions, degrees):
    if degrees == 0:
        return positions
    near_hinge = np.abs(positions[:, 0]) < BEND_BLEND_METRES / 3
    hinge_y = float(np.median(positions[near_hinge, 1])) if near_hinge.any() else float(np.median(positions[:, 1]))
    angle = math.radians(degrees) * smoothstep(-BEND_BLEND_METRES, BEND_BLEND_METRES, positions[:, 0])
    across, depth = positions[:, 0], positions[:, 1] - hinge_y
    bent = positions.copy()
    bent[:, 0] = across * np.cos(angle) + depth * np.sin(angle)
    bent[:, 1] = hinge_y - across * np.sin(angle) + depth * np.cos(angle)
    return bent


def cut_planes(part):
    planes = []
    if part["alongMetres"] is not None:
        low, high = part["alongMetres"]
        planes += [((low, 0, 0), (-1, part["leanSide"], 0)), ((high, 0, 0), (1, part["leanSide"], 0))]
    if part["frontMetres"] is not None:
        planes.append(((0, part["frontMetres"], 0), (0, -1, 0)))
    if part["bottomMetres"] is not None:
        planes.append(((0, 0, part["bottomMetres"]), (0, part["leanBottom"], -1)))
    if part["topMetres"] is not None:
        planes.append(((0, 0, part["topMetres"]), (0, part["leanTop"], 1)))
    return planes


def clip_by_plane(shell, point, normal):
    bmesh.ops.bisect_plane(
        shell,
        geom=shell.verts[:] + shell.edges[:] + shell.faces[:],
        plane_co=point,
        plane_no=Vector(normal).normalized(),
        clear_outer=True,
    )


def fill_boundary(shell, edges):
    if not edges:
        return
    bmesh.ops.triangle_fill(shell, edges=edges, use_beauty=True)
    remaining = [edge for edge in edges if edge.is_valid and edge.is_boundary]
    if remaining:
        bmesh.ops.holes_fill(shell, edges=remaining, sides=0)


def back_shift(vertex, planes, back):
    depth = back - vertex[1]
    touching = [
        np.array(normal, dtype=np.float64)
        for point, normal in planes
        if normal[1] >= 0 and abs(np.dot(normal, vertex - point) / np.linalg.norm(normal)) < PLANE_TOLERANCE
    ]
    if not touching:
        return np.array([0.0, depth, 0.0])
    constraints = np.array(touching)
    sideways = np.linalg.lstsq(constraints[:, [0, 2]], -constraints[:, 1] * depth, rcond=None)[0]
    broken = SIDE_ROUGHNESS * depth * np.sin(ROUGHNESS_FREQUENCY * (vertex[2] + 0.37 * vertex[0]))
    if np.abs(constraints[:, 0]).max() > np.abs(constraints[:, 2]).max() and constraints[:, 2].max() <= 0:
        sideways[0] += broken
    return np.array([sideways[0], depth, sideways[1]])


def boundary_loops(edges):
    links = {}
    for edge in edges:
        for vertex in edge.verts:
            links.setdefault(vertex, []).append(edge)
    loops = []
    visited = set()
    for start in edges:
        if start in visited:
            continue
        loop = []
        edge, vertex = start, start.verts[0]
        while edge not in visited:
            visited.add(edge)
            loop.append(vertex)
            vertex = edge.other_vert(vertex)
            edge = next((link for link in links[vertex] if link not in visited), edge)
        loops.append(loop)
    return loops


def ear_cap(shell, loops):
    caps = [shell.faces.new(loop) for loop in loops if len(loop) >= 3]
    return bmesh.ops.triangulate(shell, faces=caps, quad_method="BEAUTY", ngon_method="EAR_CLIP")["faces"]


def fan_cap(shell, loops):
    caps = []
    for loop in loops:
        if len(loop) < 3:
            continue
        centre = shell.verts.new(sum((vertex.co for vertex in loop), Vector()) / len(loop))
        caps += [shell.faces.new([vertex, loop[index - 1], centre]) for index, vertex in enumerate(loop)]
    return caps


def folded_share(caps):
    signed = np.array(
        [
            (face.verts[1].co.x - face.verts[0].co.x) * (face.verts[2].co.z - face.verts[0].co.z)
            - (face.verts[2].co.x - face.verts[0].co.x) * (face.verts[1].co.z - face.verts[0].co.z)
            for face in caps
        ]
    )
    return min(signed[signed > 0].sum(), -signed[signed < 0].sum()) / max(np.abs(signed).sum(), 1e-12)


def remove_faces(shell, faces, rim):
    bmesh.ops.delete(shell, geom=[face for face in faces if face.is_valid], context="FACES_ONLY")
    bmesh.ops.delete(
        shell, geom=[edge for edge in shell.edges if not edge.link_faces and edge not in rim], context="EDGES"
    )
    bmesh.ops.delete(shell, geom=[vertex for vertex in shell.verts if not vertex.link_edges], context="VERTS")


def cap_loops(shell, edges):
    loops = boundary_loops(edges)
    rim = set(edges)
    created = bmesh.ops.triangle_fill(shell, edges=edges, use_beauty=True)["geom"]
    filled = [item for item in created if isinstance(item, bmesh.types.BMFace)]
    if (
        all(edge.is_valid and len(edge.link_faces) == 2 for edge in edges)
        and not any(len(edge.link_faces) > 2 for edge in shell.edges)
        and folded_share(filled) < CAP_FOLD_SHARE
    ):
        return
    remove_faces(shell, filled, rim)
    caps = ear_cap(shell, loops)
    if folded_share(caps) >= CAP_FOLD_SHARE:
        remove_faces(shell, caps, rim)
        fan_cap(shell, loops)


def simple_boundary(shell):
    for _ in range(MANIFOLD_PASSES * SLIVER_PASSES):
        pinched = [
            vertex
            for vertex in shell.verts
            if sum(1 for edge in vertex.link_edges if edge.is_boundary) > 2
        ]
        pinched += [vertex for edge in shell.edges if len(edge.link_faces) > 2 for vertex in edge.verts]
        if not pinched:
            break
        bmesh.ops.delete(shell, geom=list(dict.fromkeys(pinched)), context="VERTS")
    shell.verts.index_update()
    labels = vertex_islands(
        len(shell.verts), np.array([[vertex.index for vertex in edge.verts] for edge in shell.edges]).reshape(-1, 2)
    )
    areas = np.bincount(
        labels[[face.verts[0].index for face in shell.faces]], weights=[face.calc_area() for face in shell.faces]
    )
    bmesh.ops.delete(
        shell,
        geom=[face for face in shell.faces if labels[face.verts[0].index] != areas.argmax()],
        context="FACES",
    )
    bmesh.ops.delete(shell, geom=[vertex for vertex in shell.verts if not vertex.link_faces], context="VERTS")
    loops = boundary_loops([edge for edge in shell.edges if edge.is_boundary])
    if len(loops) > 1:
        outer = max(loops, key=lambda loop: sum((loop[i].co - loop[i - 1].co).length for i in range(len(loop))))
        inner = [edge for edge in shell.edges if edge.is_boundary and edge.verts[0] not in outer]
        cap_loops(shell, inner)


def extrude_to_back(shell, planes, back):
    simple_boundary(shell)
    boundary = [edge for edge in shell.edges if edge.is_boundary]
    if not boundary:
        return
    extruded = bmesh.ops.extrude_edge_only(shell, edges=boundary)["geom"]
    moved = [item for item in extruded if isinstance(item, bmesh.types.BMVert)]
    for vertex in moved:
        position = np.array(vertex.co)
        vertex.co = position + back_shift(position, planes, back)
    cap_loops(shell, [item for item in extruded if isinstance(item, bmesh.types.BMEdge) and item.is_boundary])


def shell_thickness(positions, faces):
    centres, normals, _ = triangle_geometry(positions, faces)
    tree = BVHTree.FromPolygons(positions.tolist(), faces.tolist())
    thickness = np.full(len(faces), np.inf)
    for index, (centre, normal) in enumerate(zip(centres, normals)):
        hit = tree.ray_cast(Vector(centre - normal * RAY_INSET), Vector(-normal))
        if hit[0] is not None:
            thickness[index] = hit[3]
    return thickness


def drop_unused(positions, faces, keep):
    kept = faces[keep]
    used, remapped = np.unique(kept, return_inverse=True)
    return positions[used], remapped.reshape(-1, 3)


def keep_substantial_islands(positions, faces, minimum_shell):
    welded = np.unique(np.round(positions / DECIMATED_WELD_DISTANCE), axis=0, return_inverse=True)[1].reshape(-1)
    _, inverse, counts = np.unique(np.sort(welded[faces], axis=1), axis=0, return_inverse=True, return_counts=True)
    positions, faces = drop_unused(positions, faces, counts[inverse.reshape(-1)] == 1)
    labels = vertex_islands(len(positions), faces)[faces[:, 0]]
    _, _, areas = triangle_geometry(positions, faces)
    thickness = shell_thickness(positions, faces)
    keep = np.zeros(len(faces), bool)
    island_areas = np.bincount(labels, weights=areas)
    for label in np.flatnonzero(island_areas >= ISLAND_AREA_SHARE * island_areas.max()):
        members = labels == label
        keep |= members & (area_percentile(thickness[members], areas[members], MEDIAN_SHARE) >= minimum_shell)
    if not keep.any():
        raise ValueError("every island of the cut is thinner than the minimum shell")
    return drop_unused(positions, faces, keep)


def collapsible(edge):
    first, second = edge.verts
    opposite = {vertex for face in edge.link_faces for vertex in face.verts} - {first, second}
    shared = {link.other_vert(first) for link in first.link_edges} & {link.other_vert(second) for link in second.link_edges}
    return len(edge.link_faces) == 2 and shared == opposite


def collapse_slivers(shell):
    for _ in range(MANIFOLD_PASSES * SLIVER_PASSES):
        safe = [
            edge
            for face in shell.faces
            if face.calc_area() < DEGENERATE_AREA
            for edge in face.edges
            if collapsible(edge)
        ]
        if not safe:
            return
        bmesh.ops.collapse(shell, edges=[min(safe, key=lambda edge: edge.calc_length())])


def closed_holes(positions, faces):
    shell = bmesh.new()
    corners = [shell.verts.new(position) for position in positions]
    for face in faces:
        shell.faces.new([corners[index] for index in face])
    collapse_slivers(shell)
    for _ in range(MANIFOLD_PASSES):
        fins = list(
            dict.fromkeys(
                min(edge.link_faces, key=lambda face: face.calc_area())
                for edge in shell.edges
                if len(edge.link_faces) > 2
            )
        )
        if not fins:
            break
        bmesh.ops.delete(shell, geom=fins, context="FACES")
    fill_boundary(shell, [edge for edge in shell.edges if edge.is_boundary])
    bmesh.ops.triangulate(shell, faces=shell.faces[:])
    collapse_slivers(shell)
    bmesh.ops.delete(shell, geom=[face for face in shell.faces if face.calc_area() < DEGENERATE_AREA], context="FACES")
    fill_boundary(shell, [edge for edge in shell.edges if edge.is_boundary])
    bmesh.ops.triangulate(shell, faces=shell.faces[:])
    bmesh.ops.remove_doubles(shell, verts=shell.verts, dist=FINAL_WELD_DISTANCE)
    shell.verts.index_update()
    closed_positions = np.array([tuple(vertex.co) for vertex in shell.verts], dtype=np.float64)
    closed_faces = np.array([[vertex.index for vertex in face.verts] for face in shell.faces], dtype=np.int64)
    shell.free()
    return closed_positions, closed_faces


def cut_attempt(part):
    source_positions, source_faces, is_open, source_luminance_values = prepared_source(part["source"], part["object"])
    positions = source_positions @ z_rotation(math.radians(part["sourceYawDegrees"]))
    positions[:, 0] -= (positions[:, 0].min() + positions[:, 0].max()) / 2
    positions = positions @ x_rotation(-math.radians(part["sourceTiltDegrees"]))
    positions = bend_about_vertical(positions, part["bendDegrees"])
    positions = (positions - positions.min(axis=0) * [0, 1, 1]) * part["sourceScale"]
    reference = positions.copy()
    mesh = bpy.data.meshes.new("cut")
    mesh.from_pydata(positions.tolist(), [], source_faces.tolist())
    shell = bmesh.new()
    shell.from_mesh(mesh)
    bpy.data.meshes.remove(mesh)
    planes = cut_planes(part)
    for point, normal in planes:
        clip_by_plane(shell, point, normal)
    if is_open:
        rearmost = max(vertex.co.y for vertex in shell.verts)
        back = max(part["depthMetres"] or 0.0, rearmost + part["minimumShellMetres"] + BACK_MARGIN_METRES)
        extrude_to_back(shell, planes, back)
    else:
        if part["depthMetres"] is not None:
            clip_by_plane(shell, (0, part["depthMetres"], 0), (0, 1, part["leanBack"]))
        fill_boundary(shell, [edge for edge in shell.edges if edge.is_boundary])
    bmesh.ops.remove_doubles(shell, verts=shell.verts, dist=SOURCE_WELD_DISTANCE)
    bmesh.ops.recalc_face_normals(shell, faces=shell.faces)
    bmesh.ops.triangulate(shell, faces=shell.faces[:])
    if sum(face.calc_area() * face.normal.dot(face.calc_center_median()) for face in shell.faces) < 0:
        bmesh.ops.reverse_faces(shell, faces=shell.faces[:])
    mesh = bpy.data.meshes.new("cut")
    shell.to_mesh(mesh)
    shell.free()
    holder = bpy.data.objects.new("cut", mesh)
    bpy.context.collection.objects.link(holder)
    decimate(holder, part["triangles"])
    cleaned = bmesh.new()
    cleaned.from_mesh(mesh)
    bmesh.ops.remove_doubles(cleaned, verts=cleaned.verts, dist=DECIMATED_WELD_DISTANCE)
    bmesh.ops.triangulate(cleaned, faces=cleaned.faces[:])
    cleaned.to_mesh(mesh)
    cleaned.free()
    positions, faces = mesh_positions(holder.data), mesh_corners(holder.data)
    bpy.data.objects.remove(holder)
    bpy.data.meshes.remove(mesh)
    positions, faces = closed_holes(*keep_substantial_islands(positions, faces, part["minimumShellMetres"]))
    if part["topMetres"] is not None and part["leanTop"] == 0:
        near_top = np.abs(positions[:, 2] - part["topMetres"]) < TOP_SNAP_METRES
        positions[near_top, 2] = part["topMetres"]
    return positions, faces, source_luminance_values[cKDTree(reference).query(positions)[1]]


def open_edge_count(positions, faces):
    welded = np.unique(np.round(positions, WELD_DECIMALS), axis=0, return_inverse=True)[1].reshape(-1)
    edges = np.sort(welded[np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])], axis=1)
    return int(np.sum(np.unique(edges, axis=0, return_counts=True)[1] == 1))


def cut_sweep(part):
    positions, faces, luminance = cut_attempt(part)
    extent = np.ptp(positions, axis=0)
    target = np.array([part["sizeMetres"][0], part["sizeMetres"][2], part["sizeMetres"][1]])
    factors = target / extent
    if np.any(np.abs(factors - 1.0) > MAXIMUM_FIT_SPAN):
        raise ValueError(
            f"cut of {part['source']} measures {np.round(extent, DECIMALS).tolist()} m (x, depth, up) "
            f"and cannot fit {target.round(DECIMALS).tolist()} m within {MAXIMUM_FIT_SPAN:.0%}"
        )
    positions = positions * factors
    positions -= [
        (positions[:, 0].min() + positions[:, 0].max()) / 2,
        (positions[:, 1].min() + positions[:, 1].max()) / 2,
        positions[:, 2].min(),
    ]
    print(f"CHECK cut {part['source'].rsplit('/', 1)[-1]}#{part['object']} {len(faces)} triangles fitted by {np.round(factors, 3).tolist()}, {open_edge_count(positions, faces)} open edges")
    return to_gltf(positions), canonical_triangles(faces), luminance


def weld_module(vertices, faces, distance, values):
    pairs = cKDTree(vertices).query_pairs(distance, output_type="ndarray")
    graph = coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(vertices), len(vertices)))
    count, labels = connected_components(graph, directed=False)
    merged = np.zeros((count, 3))
    np.add.at(merged, labels, vertices)
    counts = np.bincount(labels, minlength=count)
    merged /= counts[:, None]
    merged_values = np.bincount(labels, weights=values, minlength=count) / counts
    remapped = labels[faces]
    sound = triangle_geometry(merged, remapped)[2] > WELD_DEGENERATE_AREA
    used, compact = np.unique(remapped[sound], return_inverse=True)
    return merged[used], compact.reshape(-1, 3), sound, merged_values[used]


def seeded_noise(points, seed, wavelength):
    generator = np.random.default_rng(seed)
    total = np.zeros(len(points))
    for _ in range(SINE_PAIRS):
        direction = generator.normal(size=3)
        direction /= np.linalg.norm(direction)
        total += np.sin(points @ direction * (2 * math.pi / wavelength) + generator.uniform(0, 2 * math.pi))
    return total / SINE_PAIRS * 0.5 + 0.5


def linear_hex(text):
    channels = np.array([int(text[index : index + HEX_COLOUR_DIGITS], 16) for index in (1, 3, 5)]) / 255
    return np.where(channels <= 0.04045, channels / 12.92, ((channels + 0.055) / 1.055) ** 2.4)


def rock_colours(positions, normals, luminance, faces, ranges, modules, tint, base_colour):
    colours = np.ones((len(positions), 4))
    base = linear_hex(base_colour)
    for module, face_range in zip(modules, ranges):
        used = np.unique(faces[face_range])
        points = positions[used]
        generator = np.random.default_rng(module["noiseSeed"])
        height = (points[:, 2] - points[:, 2].min()) / max(float(np.ptp(points[:, 2])), 1e-6)
        patches = seeded_noise(points, module["noiseSeed"], tint["noiseMetres"])
        value = generator.uniform(*tint["pieceValue"]) * (
            tint["heightValue"][0] + (tint["heightValue"][1] - tint["heightValue"][0]) * height
        )
        value *= 1.0 - tint["valueNoise"] * (patches - 0.5)
        value *= tint["albedoValue"][0] + (tint["albedoValue"][1] - tint["albedoValue"][0]) * luminance[used]
        rgb = np.repeat(np.clip(value, 0.0, 1.0)[:, None], 3, axis=1)
        for band in tint["bands"]:
            reach = band["depthMetres"] * (1.0 + band["noiseShare"] * (patches - 0.5))
            weight = (
                (1.0 - smoothstep(0.0, 1.0, (points[:, 2].max() - points[:, 2]) / reach))
                * smoothstep(band["minimumUp"] - 0.15, band["minimumUp"] + 0.15, normals[used, 2])
                * smoothstep(band["patchThreshold"] - 0.1, band["patchThreshold"] + 0.1, patches)
            )
            target = np.clip(linear_hex(band["colour"]) / base, 0.0, 1.0)
            rgb = rgb + (target * value[:, None] - rgb) * weight[:, None]
        colours[used, :3] = rgb
    return colours


def paint_colours(low, modules, ranges, config):
    tint = config["vertexTint"]
    base_colour = next(material["tint"] for material in config["materials"].values() if material["kind"] == "relief")
    positions, faces = mesh_positions(low.data), mesh_corners(low.data)
    normals = np.zeros((len(positions), 3))
    low.data.vertex_normals.foreach_get("vector", normals.ravel())
    luminance = np.zeros(len(positions))
    low.data.attributes[LUMINANCE_ATTRIBUTE].data.foreach_get("value", luminance)
    colours = rock_colours(positions, normals, luminance, faces, ranges, config["modules"], tint, base_colour)
    attribute = low.data.color_attributes.new("colour", "FLOAT_COLOR", "POINT")
    attribute.data.foreach_set("color", colours.ravel())
    low.data.color_attributes.active_color = attribute
    print(f"CHECK vertex colour painted on {len(positions)} vertices of {len(modules)} modules")


def part_shell(positions, faces, minimum_shell):
    local_positions, local_faces = drop_unused(positions, faces, np.ones(len(faces), bool))
    areas = triangle_geometry(local_positions, local_faces)[2]
    thickness = np.nan_to_num(shell_thickness(local_positions, local_faces), posinf=UNBOUNDED_METRES)
    welded_positions, welded = np.unique(np.round(local_positions, WELD_DECIMALS), axis=0, return_inverse=True)
    edges = np.sort(welded.reshape(-1)[np.concatenate([local_faces[:, [0, 1]], local_faces[:, [1, 2]], local_faces[:, [2, 0]]])], axis=1)
    unique_edges, uses = np.unique(edges, axis=0, return_counts=True)
    open_edges = welded_positions[unique_edges[uses == 1]]
    return (
        float(areas[thickness < minimum_shell].sum()),
        float(areas.sum()),
        float(np.linalg.norm(open_edges[:, 1] - open_edges[:, 0], axis=1).sum()),
    )


def measure_cut(positions, module_faces, minimum_shell, part_sizes):
    local_positions, faces = drop_unused(positions, module_faces, np.ones(len(module_faces), bool))
    centres, normals, areas = triangle_geometry(local_positions, faces)
    facing = normals[:, 2] > FRONT_FACING
    flat = (normals[:, 1] >= UP_FACING) & (centres[:, 1] >= local_positions[:, 1].max() - TOP_BAND_METRES)
    flat_heights = local_positions[np.unique(faces[flat]), 1] if flat.any() else None
    pieces = np.split(module_faces, np.cumsum(part_sizes)[:-1]) if part_sizes else [module_faces]
    thin, total, open_metres = np.sum([part_shell(positions, piece, minimum_shell) for piece in pieces], axis=0)
    front_depth = centres[facing, 2]
    return {
        "reliefMetres": round(float(np.percentile(front_depth, 95) - np.percentile(front_depth, 5)), DECIMALS)
        if facing.any()
        else 0.0,
        "thinAreaShare": round(float(thin / total), DECIMALS),
        "topFlatMetres": None if flat_heights is None else round(float(np.ptp(flat_heights)), DECIMALS),
        "topAreaSquareMetres": round(float(areas[flat].sum()), DECIMALS),
        "openEdgeMetres": round(float(open_metres), DECIMALS),
    }
