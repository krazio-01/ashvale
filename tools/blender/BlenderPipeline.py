import argparse
import importlib
import math
import os
import sys
from pathlib import Path

import bpy
from mathutils import Quaternion, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, os.environ["ASHVALE_BLENDER_PACKAGES"])

from ModelBuild import add_ortho_camera, ortho_pose
from ModelConfig import read_json, write_json
from Rig import (
    CHARACTER_TO_ARMATURE,
    BONE_AIM_CHILD,
    IDENTITY_RIGS,
    OUTPUT_FPS,
    SOURCE_TO_TARGET_BONE_MAPS,
    TWIST_REFERENCE,
    WORLD_UP,
    ActionWriter,
    ImportedArmature,
    FootHeightProbe,
    horizontal,
    import_target,
    perpendicular_to,
    pose_head,
    pose_world_rotation,
    reset_scene,
    rest_head,
    rest_world,
    set_scene_fps,
)
from PoseAuthoring import BeatClipBaker, GameFit, PoseLibrary, ReferenceMotion

BODY_BONES = ("pelvis", "neck_01", "thigh_l", "thigh_r", "calf_l", "foot_l")
WINDOW_SPEED_FRACTION = 0.6
MARK_DETECTORS = {
    "strike": {"bone": "hand_r", "planar": False},
    "travel": {"bone": "root", "planar": True},
}
BLADE_GRIP_OVERHANG = 0.12
RENDER_SIZE = (288, 384)
SKIN_COLOUR = (0.78, 0.62, 0.42, 1.0)
BLADE_COLOUR = (0.85, 0.1, 0.1, 1.0)
CLOSE_CAMERA = Vector((-3.5, -4.5, 1.6))
CLOSE_CAMERA_FOCUS = Vector((0.0, 0.0, 1.15))
REAR_CAMERA = Vector((1.8, 5.0, 2.6))
REAR_CAMERA_FOCUS = Vector((0.0, 0.0, 1.1))


class MocapRetargeter:
    def __init__(self, target, probe):
        self.target = target
        self.probe = probe
        self.armature_inverse = target.matrix_world.inverted().to_quaternion()
        self.root_rest_inverse = target.data.bones["root"].matrix_local.to_quaternion().inverted()
        self.pelvis_rest_inverse = target.data.bones["pelvis"].matrix_local.to_quaternion().inverted()
        self.target_hip = rest_head(target, "pelvis")

    def bake(self, job):
        take = ImportedArmature(job["source"])
        source = take.armature
        if job.get("action"):
            source.animation_data_create()
            source.animation_data.action = take.action_named(job["action"], job["output"])
        start, end, take_start = self.frame_range(job, source, take.fps)
        calibration_frame = int(job.get("calibrationFrame", take_start))
        scene = bpy.context.scene
        scene.frame_set(calibration_frame)

        source_of = {
            target_name: source_name
            for source_name, target_name in SOURCE_TO_TARGET_BONE_MAPS[job["rig"]].items()
            if source_name in source.data.bones and target_name in self.target.data.bones
        }
        body_names = {name: source_of[name] for name in BODY_BONES}
        is_identity = job["rig"] in IDENTITY_RIGS
        source_facing_correction = (
            Quaternion()
            if is_identity
            else self.source_facing_correction(job, source, source_of, body_names, start, end, calibration_frame)
        )
        if is_identity:
            ordered = self.mapped_bones(source_of)
            offsets = {name: Quaternion() for name in ordered}
            hip_scale = 1.0
        else:
            ordered, offsets = self.rest_alignment_offsets(source, source_of, source_facing_correction)
            target_leg = leg_length(body_heads(self.target, rest_head))
            hip_scale = target_leg / max(leg_length(body_heads(source, pose_head, body_names)), 1e-6)

        scene.frame_set(int(start))
        start_hip = source_facing_correction @ pose_head(source, source_of["pelvis"])
        speed = float(job.get("speed", 1.0))
        frame_count = int(round((end - start) / take.fps / speed * OUTPUT_FPS)) + 1
        writer = ActionWriter(self.target, job["output"])

        keyed = [pose_bone for pose_bone in self.target.pose.bones if pose_bone.name in offsets]
        rotations = {pose_bone.name: [] for pose_bone in keyed}
        inverse_rest = {pose.name: pose.bone.matrix_local.to_quaternion().inverted() for pose in keyed}
        source_bones = [(name, source.pose.bones[source_of[name]], offsets[name]) for name in ordered]
        pelvis = source.pose.bones[source_of["pelvis"]]
        hip_samples = []
        for index in range(frame_count):
            source_frame = start + (index / OUTPUT_FPS) * take.fps * speed
            whole = int(source_frame)
            scene.frame_set(whole, subframe=source_frame - whole)
            source_world = source.matrix_world
            world_rotation = {
                name: (source_facing_correction @ (source_world @ pose.matrix).to_quaternion()) @ offset
                for name, pose, offset in source_bones
            }
            for pose_bone in keyed:
                bone = pose_bone.bone
                parent_rest, parent_pose = parent_pose_rotation(bone, world_rotation, self.armature_inverse)
                desired = self.armature_inverse @ world_rotation[pose_bone.name]
                rotations[pose_bone.name].append(
                    inverse_rest[pose_bone.name] @ parent_rest @ parent_pose.inverted() @ desired
                )
            hip_samples.append(source_facing_correction @ (source_world @ pelvis.head))
        for pose_bone in keyed:
            writer.write(pose_bone.name, "rotation_quaternion", rotations[pose_bone.name])

        self.write_hip_keys(writer, hip_samples, start_hip, hip_scale, job, 0.0)
        self.probe.ground(
            job,
            min(hip.z * hip_scale for hip in hip_samples),
            self.target_hip.z,
            frame_count,
            lambda stance: self.write_hip_keys(writer, hip_samples, start_hip, hip_scale, job, stance),
        )

        take.remove()
        writer.action.name = job["output"]
        set_scene_fps(OUTPUT_FPS)
        return writer.action, frame_count, (start, take.fps * speed / OUTPUT_FPS)

    def frame_range(self, job, source, source_fps):
        start, end = job["frames"]
        take_start = start
        if source.animation_data and source.animation_data.action:
            take_start, take_end = (int(frame) for frame in source.animation_data.action.frame_range)
            if end <= start:
                start, end = take_start, take_end
        if job.get("seconds"):
            start, end = (take_start + seconds * source_fps for seconds in job["seconds"])
        return start, end, take_start

    def source_facing_correction(self, job, source, source_of, body_names, start, end, calibration_frame):
        target_back = facing_backward(body_heads(self.target, rest_head))
        source_back = facing_backward(body_heads(source, pose_head, body_names))
        if job.get("alignToTravel"):
            bpy.context.scene.frame_set(int(start))
            travel_start = pose_head(source, source_of["pelvis"])
            bpy.context.scene.frame_set(int(end))
            source_back = travel_start - pose_head(source, source_of["pelvis"])
            bpy.context.scene.frame_set(calibration_frame)
        return yaw_between(source_back, target_back)

    def mapped_bones(self, source_of):
        bones = self.target.data.bones
        return sorted((bone.name for bone in bones if bone.name in source_of), key=lambda name: len(bones[name].parent_recursive))

    def rest_alignment_offsets(self, source, source_of, source_facing_correction):
        target = self.target
        ordered = self.mapped_bones(source_of)
        matched = {}
        for name in ordered:
            rest = rest_world(target, name).to_quaternion()
            child = mapped_descendant(name, source_of)
            if child is None:
                ancestor = target.data.bones[name].parent
                while ancestor is not None and ancestor.name not in matched:
                    ancestor = ancestor.parent
                delta = Quaternion()
                if ancestor is not None:
                    delta = matched[ancestor.name] @ rest_world(target, ancestor.name).to_quaternion().inverted()
                matched[name] = delta @ rest
                continue
            target_direction = (rest_head(target, child) - rest_head(target, name)).normalized()
            source_direction = source_facing_correction @ (
                pose_head(source, source_of[child]) - pose_head(source, source_of[name])
            ).normalized()
            twist = TWIST_REFERENCE.get(name)
            if twist and all(bone_name in source_of for bone_name in twist):
                target_side = (rest_head(target, twist[1]) - rest_head(target, twist[0])).normalized()
                source_side = source_facing_correction @ (
                    pose_head(source, source_of[twist[1]]) - pose_head(source, source_of[twist[0]])
                ).normalized()
                alignment = aligning_rotation(target_direction, source_direction, target_side, source_side)
            else:
                alignment = aligning_rotation(target_direction, source_direction)
            matched[name] = alignment @ rest
        offsets = {
            name: (source_facing_correction @ pose_world_rotation(source, source_of[name])).inverted() @ matched[name]
            for name in ordered
        }
        return ordered, offsets

    def write_hip_keys(self, writer, hip_samples, start_hip, hip_scale, job, ground_offset):
        extract_root = job.get("rootMotion", "inPlace") == "extract"
        hold_feet = bool(job.get("holdFeet"))
        travel = hip_samples[-1] - hip_samples[0]
        last_index = max(len(hip_samples) - 1, 1)
        roots, pelvises = [], []
        for index, hip_world in enumerate(hip_samples):
            offset = (hip_world - start_hip) * hip_scale
            offset.z = 0.0
            sway = Vector()
            if not extract_root:
                if hold_feet:
                    sway = offset - Vector((travel.x, travel.y, 0.0)) * hip_scale * (index / last_index)
                offset = Vector()
            vertical = hip_world.z * hip_scale - self.target_hip.z - ground_offset
            roots.append(self.root_rest_inverse @ (self.armature_inverse @ offset))
            pelvises.append(self.pelvis_rest_inverse @ (self.armature_inverse @ Vector((sway.x, sway.y, vertical))))
        writer.write("root", "location", roots)
        writer.write("pelvis", "location", pelvises)


class ClipBaker:
    def __init__(self, target, fit):
        probe = FootHeightProbe(target)
        self.retargeter = MocapRetargeter(target, probe)
        self.library = PoseLibrary(target)
        self.beat_baker = BeatClipBaker(target, self.library, probe, ReferenceMotion(), fit)

    def bake(self, job):
        baker = self.beat_baker if "beats" in job else self.retargeter
        action, frame_count, source_clock = baker.bake(job)
        self.library.baked[job["output"]] = action
        print(f"BAKED {job['output']} frames={frame_count}")
        return action, frame_count, source_clock

    def close(self):
        self.library.close()


class ClipPreviewRenderer:
    VIEWS = {view: (*ortho_pose(view, (0.0, 0.0, 1.0), 6.0), 3.2) for view in ("front", "side")}

    def __init__(self, target, blade_length):
        self.target = target
        self.blade_length = blade_length
        scene = bpy.context.scene
        scene.render.engine = "BLENDER_WORKBENCH"
        scene.render.resolution_x, scene.render.resolution_y = RENDER_SIZE
        scene.display.shading.color_type = "OBJECT"
        for obj in scene.objects:
            obj.color = SKIN_COLOUR
        bpy.ops.mesh.primitive_cube_add(size=1.0)
        self.blade = bpy.context.active_object
        self.blade.name = "BladeProxy"
        self.blade.scale = (0.03, 0.03, blade_length + BLADE_GRIP_OVERHANG)
        self.blade.color = BLADE_COLOUR
        self.blade.rotation_mode = "QUATERNION"

    def render(self, frame_count, step, frame_label, directory, follow_root=False):
        close_rotation = (CLOSE_CAMERA_FOCUS - CLOSE_CAMERA).to_track_quat("-Z", "Y").to_euler()
        rear_rotation = (REAR_CAMERA_FOCUS - REAR_CAMERA).to_track_quat("-Z", "Y").to_euler()
        views = {
            **self.VIEWS,
            "close": (tuple(CLOSE_CAMERA), tuple(close_rotation), 2.3),
            "rear": (tuple(REAR_CAMERA), tuple(rear_rotation), 2.6),
        }
        scene = bpy.context.scene
        for label, (location, rotation, ortho_scale) in views.items():
            camera = add_ortho_camera(f"{label}Camera", ortho_scale)
            camera.location = location
            camera.rotation_euler = rotation
            for frame in range(1, frame_count + 1, step):
                scene.frame_set(frame)
                if follow_root:
                    root = pose_head(self.target, "root")
                    camera.location = Vector(location) + Vector((root.x, root.y, 0.0))
                self.place_blade()
                scene.render.filepath = f"{directory}/{label}_{frame:04d}_{frame_label(frame)}.png"
                bpy.ops.render.render(write_still=True)

    def place_blade(self):
        centre, direction = blade_axis(self.target)
        self.blade.location = centre + direction * ((self.blade_length - BLADE_GRIP_OVERHANG) / 2)
        self.blade.rotation_quaternion = Vector((0.0, 0.0, 1.0)).rotation_difference(direction)


def body_heads(armature, head_of, bone_of=None):
    return {role: head_of(armature, bone_of[role] if bone_of else role) for role in BODY_BONES}


def facing_backward(heads):
    left = horizontal(heads["thigh_l"] - heads["thigh_r"])
    return WORLD_UP.cross(left).normalized()


def yaw_between(from_direction, to_direction):
    source = horizontal(from_direction)
    target = horizontal(to_direction)
    return Quaternion(WORLD_UP, math.atan2(source.cross(target).z, source.dot(target)))


def leg_length(heads):
    return (heads["thigh_l"] - heads["calf_l"]).length + (heads["calf_l"] - heads["foot_l"]).length


def aligning_rotation(from_primary, to_primary, from_secondary=None, to_secondary=None):
    swing = from_primary.rotation_difference(to_primary)
    if from_secondary is None:
        return swing
    rotated = swing @ from_secondary
    projected_from = perpendicular_to(rotated, to_primary)
    projected_to = perpendicular_to(to_secondary, to_primary)
    if projected_from.length < 1e-4 or projected_to.length < 1e-4:
        return swing
    projected_from.normalize()
    projected_to.normalize()
    angle = math.atan2(projected_from.cross(projected_to).dot(to_primary), projected_from.dot(projected_to))
    return Quaternion(to_primary, angle) @ swing


def mapped_descendant(name, source_of):
    child = BONE_AIM_CHILD.get(name)
    while child is not None and child not in source_of:
        child = BONE_AIM_CHILD.get(child)
    return child


def parent_pose_rotation(bone, world_rotation, armature_inverse):
    parent = bone.parent
    if parent is None:
        return Quaternion(), Quaternion()
    parent_rest = parent.matrix_local.to_quaternion()
    ancestor = parent
    while ancestor is not None and ancestor.name not in world_rotation:
        ancestor = ancestor.parent
    if ancestor is None:
        return parent_rest, parent_rest
    ancestor_pose = armature_inverse @ world_rotation[ancestor.name]
    if ancestor is parent:
        return parent_rest, ancestor_pose
    delta = ancestor_pose @ ancestor.matrix_local.to_quaternion().inverted()
    return parent_rest, delta @ parent_rest


def blade_axis(target):
    knuckles = [pose_head(target, f"{finger}_01_r") for finger in ("index", "middle", "ring", "pinky")]
    centre = sum(knuckles, Vector()) / len(knuckles)
    return centre, (knuckles[0] - knuckles[3]).normalized()


def detector_speeds(target, frame_count):
    speeds = {name: [] for name in MARK_DETECTORS}
    previous = {}
    for frame in range(1, frame_count + 1):
        bpy.context.scene.frame_set(frame)
        for name, detector in MARK_DETECTORS.items():
            position = pose_head(target, detector["bone"])
            if detector["planar"]:
                position.z = 0.0
            speeds[name].append((position - previous[name]).length * OUTPUT_FPS if name in previous else 0.0)
            previous[name] = position
    return speeds


def speed_window(speeds):
    peak = max(range(len(speeds)), key=speeds.__getitem__)
    threshold = speeds[peak] * WINDOW_SPEED_FRACTION
    start = peak
    while start > 0 and speeds[start - 1] >= threshold:
        start -= 1
    end = peak
    while end < len(speeds) - 1 and speeds[end + 1] >= threshold:
        end += 1
    return start, end, peak


def print_motion_profile(target, frame_count, blade_length, frame_label):
    speeds = detector_speeds(target, frame_count)
    hand_speeds = speeds["strike"]
    for frame in range(1, frame_count + 1):
        bpy.context.scene.frame_set(frame)
        hand = pose_head(target, "hand_r")
        pelvis = pose_head(target, "pelvis")
        root = pose_head(target, "root")
        centre, direction = blade_axis(target)
        tip = CHARACTER_TO_ARMATURE @ (centre + direction * blade_length - root)
        aim = CHARACTER_TO_ARMATURE @ direction
        grip = CHARACTER_TO_ARMATURE @ (hand - root)
        feet = [CHARACTER_TO_ARMATURE @ (pose_head(target, name) - root) for name in ("foot_l", "foot_r")]
        print(
            f"PROFILE frame={frame} handSpeed={hand_speeds[frame - 1]:.2f} pelvisZ={pelvis.z:.3f} rootX={root.x:.3f} rootY={root.y:.3f}"
            f" tip(right,forward,up)=({tip.x:.2f},{tip.y:.2f},{tip.z:.2f}) aim=({aim.x:.2f},{aim.y:.2f},{aim.z:.2f})"
            f" hand=({grip.x:.2f},{grip.y:.2f},{grip.z:.2f})"
            f" footL=({feet[0].x:.3f},{feet[0].y:.3f},{feet[0].z:.3f}) footR=({feet[1].x:.3f},{feet[1].y:.3f},{feet[1].z:.3f})"
        )
    last = max(frame_count - 1, 1)
    for name, samples in speeds.items():
        start, end, peak = speed_window(samples)
        if samples[peak] == 0:
            continue
        metres = sum(samples[start : end + 1]) / OUTPUT_FPS
        print(
            f"WINDOW {name} from={start / last:.2f} to={end / last:.2f} peak={peak / last:.2f} frames={frame_count}"
            f" source={frame_label(start + 1)}..{frame_label(end + 1)} metres={metres:.2f}",
            flush=True,
        )


def reset_pose(target):
    target.animation_data.action = None
    for pose_bone in target.pose.bones:
        pose_bone.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        pose_bone.location = (0.0, 0.0, 0.0)


def load_clip_job(jobs_path):
    config = read_json(jobs_path)
    if config["fps"] != OUTPUT_FPS:
        raise ValueError(f"clip manifest runs at {config['fps']} fps but Rig.OUTPUT_FPS is {OUTPUT_FPS}")
    reset_scene()
    target = import_target(config["target"])
    fit = GameFit.from_config(config["game"], target)
    return config, target, fit, ClipBaker(target, fit)


def run_bake(jobs_path, output_path, marks_path):
    config, target, _, baker = load_clip_job(jobs_path)
    produced = [action for job in config["jobs"] for action, _, _ in [baker.bake(job)] if not job.get("poseSource")]
    baker.close()
    write_json(marks_path, baker.beat_baker.clip_marks, indent=2, sort_keys=True)
    for action in list(bpy.data.actions):
        if action not in produced:
            bpy.data.actions.remove(action)
    for obj in [obj for obj in bpy.data.objects if obj != target]:
        bpy.data.objects.remove(obj, do_unlink=True)
    reset_pose(target)
    bpy.ops.export_scene.gltf(
        filepath=output_path,
        export_format="GLB",
        export_animation_mode="ACTIONS",
        export_force_sampling=True,
        export_skins=False,
        export_yup=True,
        export_def_bones=False,
    )
    print(f"EXPORTED {len(produced)} clips -> {output_path}")


def run_audition(jobs_path, directory, step, follow_root):
    config, target, fit, baker = load_clip_job(jobs_path)
    *prerequisites, job = config["jobs"]
    for prerequisite in prerequisites:
        baker.bake(prerequisite)
    _, frame_count, source_clock = baker.bake(job)
    baker.close()

    def frame_label(frame):
        if source_clock is None:
            return f"t{(frame - 1) / OUTPUT_FPS:.2f}"
        source_start, source_frames_per_frame = source_clock
        return f"src{source_start + round((frame - 1) * source_frames_per_frame)}"

    print_motion_profile(target, frame_count, fit.blade_length, frame_label)
    ClipPreviewRenderer(target, fit.blade_length).render(frame_count, step, frame_label, directory, follow_root)
    print(f"AUDITION {job['output']} frames={frame_count}")


def parse_arguments():
    parser = argparse.ArgumentParser(prog="BlenderPipeline.py", description="Run inside Blender after the -- separator")
    modes = parser.add_subparsers(dest="mode", required=True)
    bake_mode = modes.add_parser("bake")
    bake_mode.add_argument("jobs_path")
    bake_mode.add_argument("output_path")
    bake_mode.add_argument("marks_path")
    audition_mode = modes.add_parser("audition")
    audition_mode.add_argument("jobs_path")
    audition_mode.add_argument("directory")
    audition_mode.add_argument("step", type=int)
    audition_mode.add_argument("--follow-root", action="store_true")
    model_mode = modes.add_parser("model", help="run stages of a model build in one Blender process")
    model_mode.add_argument("stages", type=lambda value: value.split(","))
    model_mode.add_argument("recipe_file")
    model_mode.add_argument("work_root")
    return parser.parse_args(sys.argv[sys.argv.index("--") + 1:])


def load_stage_registry():
    for module_path in sorted(Path(__file__).parent.glob("*Stages.py")):
        importlib.import_module(module_path.stem)
    return importlib.import_module("ModelStages")


arguments = parse_arguments()
if arguments.mode == "bake":
    run_bake(arguments.jobs_path, arguments.output_path, arguments.marks_path)
elif arguments.mode == "audition":
    run_audition(arguments.jobs_path, arguments.directory, arguments.step, arguments.follow_root)
elif arguments.mode == "model":
    load_stage_registry().run_stages(arguments.stages, arguments.recipe_file, arguments.work_root)
