import type { Handedness } from "@/types/combat";

type Triple = readonly [number, number, number];

export type FootPlace = Triple;

export interface IStrikeKey {
    at: number;
    hips: Triple;
    pelvis: Triple;
    chest: Triple;
    hilt: Triple;
    blade: Triple;
    free: Triple;
    grip?: number;
}

export interface IFootStep {
    foot: Handedness;
    from: number;
    to: number;
    place: FootPlace;
    lift?: number;
}

export interface IStrikeRoutine {
    raised: number;
    contact: number;
    followThrough: number;
    charge?: { from: number; to: number };
    start: Record<Handedness, FootPlace>;
    steps: readonly IFootStep[];
    keys: readonly IStrikeKey[];
}

export const HEAVY_STEPPING: IStrikeRoutine = {
    raised: 0.48,
    contact: 0.618,
    followThrough: 0.708,
    charge: { from: 0.2, to: 0.34 },
    start: { left: [0.19, 0.163, -6], right: [-0.167, -0.231, -44] },
    steps: [
        { foot: "left", from: 0.02, to: 0.16, place: [0.2, 0.36, 20], lift: 0.05 },
        { foot: "right", from: 0.35, to: 0.56, place: [-0.16, 1.56, 4], lift: 0.17 },
        { foot: "left", from: 0.53, to: 0.74, place: [0.22, 0.62, 46], lift: 0.04 },
    ],
    keys: [
        {
            at: 0,
            hips: [0, 0.04, 0],
            pelvis: [-15, 3, 0],
            chest: [-20, 5, 0],
            hilt: [-0.28, -0.42, 0.22],
            blade: [-0.2, 0.3, 0.93],
            free: [0.3, -0.42, 0.15],
        },
        {
            at: 0.1,
            hips: [0, 0.15, -0.04],
            pelvis: [-34, 6, 1],
            chest: [-48, 12, 3],
            hilt: [-0.46, -0.36, 0.12],
            blade: [-0.85, -0.2, 0.2],
            free: [0.3, -0.2, 0.36],
        },
        {
            at: 0.2,
            hips: [-0.02, 0.16, -0.05],
            pelvis: [-44, 4, 2],
            chest: [-66, 6, 4],
            hilt: [-0.62, -0.26, 0.02],
            blade: [-0.58, -0.21, -0.79],
            free: [0.36, 0.02, 0.38],
        },
        {
            at: 0.34,
            hips: [-0.09, 0.45, -0.22],
            pelvis: [-68, 8, 8],
            chest: [-108, 16, 14],
            hilt: [-0.5, -0.32, -0.03],
            blade: [0.21, 0.06, -0.95],
            free: [0.4, 0.12, 0.38],
        },
        {
            at: 0.41,
            hips: [-0.05, 0.3, 0.08],
            pelvis: [-52, 4, 3],
            chest: [-92, 4, 5],
            hilt: [-0.57, 0, 0.1],
            blade: [0.73, 0.75, -0.6],
            free: [0.4, -0.02, 0.4],
        },
        {
            at: 0.48,
            hips: [0.01, 0.12, 0.5],
            pelvis: [-34, -3, -2],
            chest: [-64, -9, -7],
            hilt: [-0.3, 0.52, 0.2],
            blade: [0.35, 0.65, -0.54],
            free: [0.4, -0.1, 0.38],
        },
        {
            at: 0.535,
            hips: [0.02, 0.15, 0.8],
            pelvis: [2, 4, 4],
            chest: [-16, 0, 0],
            hilt: [-0.26, 0.4, 0.32],
            blade: [-0.5, 0.8, -0.25],
            free: [0.4, -0.16, 0.28],
        },
        {
            at: 0.585,
            hips: [0.03, 0.2, 1.0],
            pelvis: [18, 10, 7],
            chest: [6, 11, 6],
            hilt: [-0.14, 0.2, 0.46],
            blade: [-0.6, 0.76, 0.14],
            free: [0.46, -0.15, 0.08],
        },
        {
            at: 0.618,
            hips: [0.04, 0.28, 1.12],
            pelvis: [32, 14, 10],
            chest: [26, 21, 13],
            hilt: [-0.03, -0.05, 0.52],
            blade: [-0.58, 0.6, 0.5],
            free: [0.42, -0.24, 0],
        },
        {
            at: 0.643,
            hips: [0.05, 0.34, 1.19],
            pelvis: [41, 17, 15],
            chest: [44, 29, 19],
            hilt: [0.06, -0.21, 0.5],
            blade: [-0.46, 0.36, 0.8],
            free: [0.39, -0.28, -0.06],
        },
        {
            at: 0.668,
            hips: [0.05, 0.38, 1.24],
            pelvis: [47, 18, 17],
            chest: [56, 34, 23],
            hilt: [0.13, -0.3, 0.46],
            blade: [0.4, -0.25, 0.88],
            free: [0.36, -0.3, -0.11],
        },
        {
            at: 0.693,
            hips: [0.05, 0.4, 1.27],
            pelvis: [50, 19, 18],
            chest: [64, 37, 26],
            hilt: [0.18, -0.34, 0.42],
            blade: [0.78, -0.55, 0.25],
            free: [0.34, -0.31, -0.14],
        },
        {
            at: 0.783,
            hips: [0.05, 0.43, 1.32],
            pelvis: [55, 19, 21],
            chest: [78, 40, 31],
            hilt: [0.27, -0.35, 0.34],
            blade: [0.93, -0.2, -0.3],
            free: [0.32, -0.33, -0.14],
        },
        {
            at: 0.943,
            hips: [0.04, 0.3, 1.29],
            pelvis: [44, 12, 12],
            chest: [62, 26, 18],
            hilt: [0.22, -0.34, 0.38],
            blade: [0.93, -0.1, 0.15],
            free: [0.3, -0.38, 0],
        },
    ],
};

export const PASSING_CUT: IStrikeRoutine = {
    raised: 0.42,
    contact: 0.55,
    followThrough: 0.72,
    charge: { from: 0.3, to: 0.42 },
    start: { left: [0.19, 0.163, -6], right: [-0.167, -0.231, -44] },
    steps: [
        { foot: "left", from: 0.04, to: 0.24, place: [0.16, 0.5, 8], lift: 0.06 },
        { foot: "right", from: 0.36, to: 0.59, place: [-0.2, 1.2, 0], lift: 0.1 },
        { foot: "left", from: 0.62, to: 0.86, place: [0.05, 1.84, -2], lift: 0.08 },
        { foot: "right", from: 0.96, to: 1.2, place: [-0.295, 1.49, -40], lift: 0.05 },
    ],
    keys: [
        {
            at: 0,
            hips: [0, 0.04, 0],
            pelvis: [-15, 3, 0],
            chest: [-20, 5, 0],
            hilt: [-0.28, -0.42, 0.22],
            blade: [-0.2, 0.3, 0.93],
            free: [0.3, -0.42, 0.15],
        },
        {
            at: 0.16,
            hips: [0.03, 0.1, 0.12],
            pelvis: [6, 5, -2],
            chest: [14, 8, -3],
            hilt: [-0.06, -0.38, 0.38],
            blade: [0.7, 0.05, 0.6],
            free: [0.34, -0.32, 0.2],
        },
        {
            at: 0.32,
            hips: [0.05, 0.18, 0.28],
            pelvis: [26, 7, -3],
            chest: [50, 14, -5],
            hilt: [0.18, -0.4, 0.3],
            blade: [0.74, -0.06, -0.66],
            free: [0.4, -0.32, 0.08],
        },
        {
            at: 0.42,
            hips: [0.05, 0.21, 0.38],
            pelvis: [28, 8, -3],
            chest: [57, 16, -5],
            hilt: [0.2, -0.42, 0.28],
            blade: [0.68, -0.1, -0.73],
            free: [0.4, -0.32, 0.06],
        },
        {
            at: 0.5,
            hips: [0.03, 0.2, 0.58],
            pelvis: [20, 10, -2],
            chest: [48, 20, -4],
            hilt: [0.2, -0.42, 0.38],
            blade: [0.88, -0.3, -0.45],
            free: [0.42, -0.28, 0.04],
        },
        {
            at: 0.55,
            hips: [0.02, 0.21, 0.76],
            pelvis: [10, 11, 0],
            chest: [36, 23, -1],
            hilt: [0.13, -0.41, 0.48],
            blade: [0.97, -0.34, 0.25],
            free: [0.44, -0.24, 0],
        },
        {
            at: 0.585,
            hips: [-0.01, 0.23, 0.9],
            pelvis: [-2, 12, 2],
            chest: [16, 24, 1],
            hilt: [-0.02, -0.34, 0.53],
            blade: [0.5, -0.08, 0.86],
            free: [0.46, -0.22, -0.04],
        },
        {
            at: 0.62,
            hips: [-0.03, 0.24, 1.04],
            pelvis: [-12, 11, 3],
            chest: [-6, 23, 3],
            hilt: [-0.2, -0.3, 0.5],
            blade: [-0.35, 0.06, 0.93],
            free: [0.47, -0.2, -0.08],
        },
        {
            at: 0.66,
            hips: [-0.05, 0.22, 1.17],
            pelvis: [-20, 9, 4],
            chest: [-24, 20, 5],
            hilt: [-0.42, -0.29, 0.39],
            blade: [-0.9, 0, 0.4],
            free: [0.46, -0.22, -0.1],
        },
        {
            at: 0.72,
            hips: [-0.07, 0.17, 1.32],
            pelvis: [-25, 8, 4],
            chest: [-36, 15, 6],
            hilt: [-0.55, -0.28, 0.26],
            blade: [-0.96, -0.24, 0.05],
            free: [0.44, -0.26, -0.1],
        },
        {
            at: 0.86,
            hips: [-0.11, 0.1, 1.55],
            pelvis: [-21, 4, 3],
            chest: [-35, 8, 5],
            hilt: [-0.52, -0.37, 0.16],
            blade: [-0.8, -0.55, 0.06],
            free: [0.4, -0.34, -0.06],
        },
        {
            at: 1.06,
            hips: [-0.13, 0.06, 1.67],
            pelvis: [-16, 3, 2],
            chest: [-29, 4, 3],
            hilt: [-0.46, -0.43, 0.13],
            blade: [-0.7, -0.68, 0.16],
            free: [0.36, -0.4, 0],
        },
        {
            at: 1.4,
            hips: [-0.13, 0.05, 1.71],
            pelvis: [-15, 3, 1],
            chest: [-26, 4, 2],
            hilt: [-0.43, -0.45, 0.14],
            blade: [-0.64, -0.7, 0.28],
            free: [0.33, -0.41, 0.06],
        },
        {
            at: 1.7,
            hips: [-0.13, 0.05, 1.72],
            pelvis: [-15, 3, 0],
            chest: [-21, 5, 1],
            hilt: [-0.36, -0.42, 0.2],
            blade: [-0.42, -0.12, 0.88],
            free: [0.31, -0.42, 0.12],
        },
    ],
};
