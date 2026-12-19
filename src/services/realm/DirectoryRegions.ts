import "server-only";
import {
    EDGE_CLEAR_LENGTH,
    FEATURE_RULES,
    LINK_DESIGN,
    EDGE_RULES,
    REGION_DESIGN,
    ROOT_REGION,
    SPACE_BUDGET,
} from "@/constants/realm";
import type {
    EdgeKind,
    FeatureKind,
    IChapterRegion,
    IGithubFile,
    IGithubTree,
    IPlannedLink,
} from "@/types/realm";
import type { IBoxFrame, IEdgeStrip, IRegionBox } from "@/types/world";
import { distanceOutsideBox, distanceOutsideBoxFrame } from "@/lib/groundBoxes";
import { valueInRange, randomOffset, clamp, TEXT_ORDER } from "@/lib/helpers";
import type { RandomSource } from "@/lib/helpers";

const EDGE_SAMPLE_SIDES = [-1, 0, 1];

interface IDirectoryNode {
    path: string;
    displayName: string;
    nestingDepth: number;
    fileCount: number;
    comparedFileCount: number;
    changedFileCount: number;
    removedFileCount: number;
    parent: IDirectoryNode | null;
    children: Map<string, IDirectoryNode>;
}

export function selectChapterRegions(
    tree: IGithubTree,
    previousFiles: readonly IGithubFile[]
): { regions: IChapterRegion[]; branchCount: number } {
    const directoryDoublings = Math.log2(tree.directoryPaths.length + 1);
    const routeLength = clamp(
        FEATURE_RULES.minimumRouteRooms + Math.floor(directoryDoublings),
        FEATURE_RULES.minimumRouteRooms,
        FEATURE_RULES.maximumRouteRooms
    );
    const branchCount = Math.min(
        FEATURE_RULES.maximumBranches,
        Math.floor(directoryDoublings / FEATURE_RULES.directoryDoublingsPerBranch)
    );
    const regionCount = routeLength + branchCount;
    const directories = selectRegionDirectories(
        buildDirectoryTree(tree, previousFiles),
        regionCount
    );
    const sizeRatios = sizeRatiosOf(directories);
    const reserved = new Set(directories.map(({ path }) => path));
    const regions = Array.from({ length: regionCount }, (_, index) => {
        const isRepeat = index >= directories.length;
        const directoryIndex = repeatedDirectoryIndex(index, directories.length);
        const directory = directories[directoryIndex];
        let regionId = directory.path;
        if (isRepeat) {
            const prefix = directory.path + REGION_DESIGN.repeatIdSeparator;
            let suffix = index;
            do {
                regionId = prefix + suffix++;
            } while (reserved.has(regionId));
            reserved.add(regionId);
        }
        return buildRegion(directory, regionId, sizeRatios[directoryIndex]);
    });
    return { regions, branchCount };
}

function repeatedDirectoryIndex(index: number, directoryCount: number): number {
    if (index < directoryCount) return index;
    const firstRepeat = directoryCount > 1 ? 1 : 0;
    return firstRepeat + ((index - directoryCount) % (directoryCount - firstRepeat));
}

function buildDirectoryTree(
    tree: IGithubTree,
    previousFiles: readonly IGithubFile[]
): IDirectoryNode {
    const rootDirectory = createDirectoryNode(ROOT_REGION.id, ROOT_REGION.displayName, 0, null);
    const directoryByPath = new Map([[rootDirectory.path, rootDirectory]]);

    for (const directoryPath of tree.directoryPaths)
        insertDirectory(directoryByPath, rootDirectory, directoryPath);

    countFileChanges(rootDirectory, directoryByPath, tree.files, previousFiles);

    const directories = Array.from(directoryByPath.values());

    for (let index = directories.length - 1; index > 0; index--) {
        const directory = directories[index];

        if (!directory.parent) continue;

        directory.parent.fileCount += directory.fileCount;
        directory.parent.comparedFileCount += directory.comparedFileCount;
        directory.parent.changedFileCount += directory.changedFileCount;
        directory.parent.removedFileCount += directory.removedFileCount;
    }

    return rootDirectory;
}

function countFileChanges(
    rootDirectory: IDirectoryNode,
    directoryByPath: ReadonlyMap<string, IDirectoryNode>,
    current: readonly IGithubFile[],
    previous: readonly IGithubFile[]
): void {
    const countCurrent = (file: IGithubFile, isChanged: boolean): void => {
        const directory = findContainingDirectory(rootDirectory, directoryByPath, file.path);
        directory.fileCount++;
        directory.comparedFileCount++;
        if (isChanged) directory.changedFileCount++;
    };
    const countRemoved = (file: IGithubFile): void => {
        const directory = findContainingDirectory(rootDirectory, directoryByPath, file.path);
        directory.comparedFileCount++;
        directory.changedFileCount++;
        directory.removedFileCount++;
    };

    if (pathsStrictlyIncrease(current) && pathsStrictlyIncrease(previous)) {
        let previousIndex = 0;
        for (const file of current) {
            while (previousIndex < previous.length && previous[previousIndex].path < file.path)
                countRemoved(previous[previousIndex++]);
            const isMatch = previous[previousIndex]?.path === file.path;
            countCurrent(file, !isMatch || previous[previousIndex].sha !== file.sha);
            if (isMatch) previousIndex++;
        }
        while (previousIndex < previous.length) countRemoved(previous[previousIndex++]);
        return;
    }

    const previousShaByPath = new Map<string, string>();
    for (const file of previous) previousShaByPath.set(file.path, file.sha);
    const matchedPaths = new Set<string>();
    for (const file of current) {
        const previousSha = previousShaByPath.get(file.path);
        if (previousSha !== undefined) matchedPaths.add(file.path);
        countCurrent(file, previousSha !== file.sha);
    }
    for (const file of previous) if (!matchedPaths.has(file.path)) countRemoved(file);
}

function pathsStrictlyIncrease(files: readonly IGithubFile[]): boolean {
    for (let index = 1; index < files.length; index++)
        if (files[index - 1].path >= files[index].path) return false;
    return true;
}

function findContainingDirectory(
    rootDirectory: IDirectoryNode,
    directoryByPath: ReadonlyMap<string, IDirectoryNode>,
    filePath: string
): IDirectoryNode {
    let separatorIndex = filePath.lastIndexOf("/");

    while (separatorIndex >= 0) {
        const directory = directoryByPath.get(filePath.slice(0, separatorIndex));
        if (directory) return directory;

        separatorIndex = separatorIndex === 0 ? -1 : filePath.lastIndexOf("/", separatorIndex - 1);
    }

    return rootDirectory;
}

function createDirectoryNode(
    path: string,
    displayName: string,
    nestingDepth: number,
    parent: IDirectoryNode | null
): IDirectoryNode {
    return {
        path,
        displayName,
        nestingDepth,
        parent,
        fileCount: 0,
        comparedFileCount: 0,
        changedFileCount: 0,
        removedFileCount: 0,
        children: new Map(),
    };
}

function insertDirectory(
    directoryByPath: Map<string, IDirectoryNode>,
    rootDirectory: IDirectoryNode,
    directoryPath: string
): void {
    const known = directoryByPath.get(directoryPath);
    if (known && known !== rootDirectory) return;

    const separator = directoryPath.lastIndexOf("/");
    if (separator >= 0) {
        const parent = directoryByPath.get(directoryPath.slice(0, separator));
        if (parent && parent !== rootDirectory) {
            const name = directoryPath.slice(separator + 1);
            const child = createDirectoryNode(directoryPath, name, parent.nestingDepth + 1, parent);
            parent.children.set(name, child);
            directoryByPath.set(directoryPath, child);
            return;
        }
    }

    let directory = rootDirectory;
    let segmentStart = 0;

    for (;;) {
        const separatorIndex = directoryPath.indexOf("/", segmentStart);
        const segmentEnd = separatorIndex === -1 ? directoryPath.length : separatorIndex;
        const segment = directoryPath.slice(segmentStart, segmentEnd);

        let child = directory.children.get(segment);

        if (!child) {
            child = createDirectoryNode(
                directoryPath.slice(0, segmentEnd),
                segment,
                directory.nestingDepth + 1,
                directory
            );

            directory.children.set(segment, child);
            directoryByPath.set(child.path, child);
        }

        directory = child;

        if (separatorIndex === -1) return;
        segmentStart = separatorIndex + 1;
    }
}

function selectRegionDirectories(
    rootDirectory: IDirectoryNode,
    regionCount: number
): IDirectoryNode[] {
    const budgetBesideRoot = regionCount - 1;
    const directoriesWithNoSplit = new Set<IDirectoryNode>();

    const selected = childrenHoldingFiles(rootDirectory).slice(0, budgetBesideRoot);

    while (selected.length < budgetBesideRoot) {
        const slotsForChildren = budgetBesideRoot - selected.length + 1;
        let directoryToSplit: IDirectoryNode | undefined;

        for (const directory of selected) {
            if (directoriesWithNoSplit.has(directory)) continue;
            if (directoryToSplit && compareFileCount(directory, directoryToSplit) >= 0) continue;
            if (hasMultipleFileChildren(directory)) directoryToSplit = directory;
            else directoriesWithNoSplit.add(directory);
        }
        if (!directoryToSplit) break;

        selected.splice(selected.indexOf(directoryToSplit), 1);
        selected.push(...childrenHoldingFiles(directoryToSplit).slice(0, slotsForChildren));
    }

    return [rootDirectory, ...selected.sort(compareFileCount)];
}

function hasMultipleFileChildren(directory: IDirectoryNode): boolean {
    let found = false;
    for (const child of directory.children.values()) {
        if (child.fileCount <= 0) continue;
        if (found) return true;
        found = true;
    }
    return false;
}

function childrenHoldingFiles(directory: IDirectoryNode): IDirectoryNode[] {
    const children: IDirectoryNode[] = [];
    for (const child of directory.children.values()) {
        if (child.fileCount > 0) children.push(child);
    }
    return children.sort(compareFileCount);
}

function compareFileCount(first: IDirectoryNode, second: IDirectoryNode): number {
    return first.fileCount === second.fileCount
        ? TEXT_ORDER.compare(first.path, second.path)
        : second.fileCount - first.fileCount;
}

function sizeRatiosOf(directories: IDirectoryNode[]): number[] {
    const logFileCounts = directories.map((directory) => Math.log(directory.fileCount + 1));
    let smallestLog = Infinity;
    let largestLog = -Infinity;
    for (let index = 1; index < logFileCounts.length; index += 1) {
        smallestLog = Math.min(smallestLog, logFileCounts[index]);
        largestLog = Math.max(largestLog, logFileCounts[index]);
    }
    const logRange = largestLog - smallestLog;
    return logFileCounts.map((logFileCount, index) => {
        if (index === 0) return REGION_DESIGN.spawnSizeRatio;
        return logRange === 0 ? 1 : (logFileCount - smallestLog) / logRange;
    });
}

function buildRegion(
    directory: IDirectoryNode,
    regionId: string,
    sizeRatio: number
): IChapterRegion {
    const comparedFileCount = Math.max(1, directory.comparedFileCount);
    return {
        regionId,
        directoryPath: directory.path,
        displayName: directory.displayName,
        mapPosition: [0, 0],
        floorSize: [0, 0],
        nestingDepth: directory.nestingDepth,
        fileCount: directory.fileCount,
        role: "route",
        routeIndex: 0,
        sizeRatio,
        changeShare: directory.changedFileCount / comparedFileCount,
        removedShare: directory.removedFileCount / comparedFileCount,
        level: 0,
        enemyCount: 0,
        edge: { kind: "layered", outward: [1, 0], lane: null },
    };
}

export function arrangeRoute(
    spawnRegion: IChapterRegion,
    regionsToPlace: IChapterRegion[],
    branchCount: number
): { route: IChapterRegion[]; sideRooms: IChapterRegion[] } {
    const regionsAscendingByFileCount = [...regionsToPlace].sort((first, second) =>
        first.fileCount === second.fileCount
            ? TEXT_ORDER.compare(first.regionId, second.regionId)
            : first.fileCount - second.fileCount
    );
    const route = [spawnRegion, ...regionsAscendingByFileCount.slice(branchCount)];
    for (const [routeIndex, region] of route.entries()) region.routeIndex = routeIndex;

    return { route, sideRooms: regionsAscendingByFileCount.slice(0, branchCount) };
}

export function enemyCountFor(
    kind: FeatureKind,
    intensity: number,
    nextRandom: RandomSource
): number {
    if (!FEATURE_RULES.fightKinds.some((fightKind) => fightKind === kind)) return 0;
    if (kind === "bossArena") return 1;
    if (kind === "elite") return FEATURE_RULES.enemyCountRange[0];
    const share = clamp(intensity + randomOffset(nextRandom, FEATURE_RULES.enemyCountJitter), 0, 1);
    return Math.round(valueInRange(FEATURE_RULES.enemyCountRange, share));
}

export function fightFloorAcrossMetres(enemyCount: number): number {
    const [fewestEnemies, mostEnemies] = FEATURE_RULES.enemyCountRange;
    const crowd = clamp((enemyCount - fewestEnemies) / (mostEnemies - fewestEnemies), 0, 1);
    return valueInRange(SPACE_BUDGET.fightFloorMetres, crowd);
}

export function resolveRouteHeadingAt(hostRegion: IChapterRegion, route: IChapterRegion[]): number {
    const hostIndex = hostRegion.routeIndex;
    const previousRegion = route[hostIndex - 1] ?? hostRegion;
    const nextRegion = route[hostIndex + 1] ?? hostRegion;

    return Math.atan2(
        nextRegion.mapPosition[1] - previousRegion.mapPosition[1],
        nextRegion.mapPosition[0] - previousRegion.mapPosition[0]
    );
}

export function measureEdgeClearance(
    strip: IEdgeStrip,
    obstacles: readonly IBoxFrame[],
    bestClearance: number
): number {
    if (obstacles.length === 0) return Infinity;
    let nearest = Infinity;
    for (let step = 0; step <= EDGE_RULES.clearSamples; step += 1) {
        const along = (EDGE_CLEAR_LENGTH * step) / EDGE_RULES.clearSamples;
        for (const side of EDGE_SAMPLE_SIDES) {
            const x = strip.lipX + strip.outwardX * along - strip.outwardZ * side * strip.halfWidth;
            const z = strip.lipZ + strip.outwardZ * along + strip.outwardX * side * strip.halfWidth;
            for (const frame of obstacles) {
                const dx = x - frame.centerX;
                const dz = z - frame.centerZ;
                if (Math.abs(dx * frame.cosine - dz * frame.sine) - frame.halfWidth >= nearest)
                    continue;
                if (Math.abs(dx * frame.sine + dz * frame.cosine) - frame.halfDepth >= nearest)
                    continue;
                nearest = Math.min(nearest, distanceOutsideBoxFrame(x, z, frame));
                if (nearest <= bestClearance) return nearest;
            }
        }
    }
    return nearest;
}

export function edgeKindOf(strip: IEdgeStrip, fightFloors: readonly IRegionBox[]): EdgeKind {
    const { lipX, lipZ, outwardX, outwardZ, halfWidth } = strip;
    for (const side of EDGE_SAMPLE_SIDES) {
        const x = lipX - outwardZ * side * halfWidth;
        const z = lipZ + outwardX * side * halfWidth;
        for (const box of fightFloors) {
            if (
                distanceOutsideBox(x, z, box.centerX, box.centerZ, box.halfWidth, box.halfDepth) <
                EDGE_RULES.guardReach
            )
                return "guarded";
        }
    }
    return "overlook";
}

export function buildLink(fromRegion: IChapterRegion, toRegion: IChapterRegion): IPlannedLink {
    return {
        fromRegionId: fromRegion.regionId,
        toRegionId: toRegion.regionId,
        laneWidth: clamp(
            Math.min(fromRegion.floorSize[0], toRegion.floorSize[0]) * LINK_DESIGN.widthRatio,
            LINK_DESIGN.minWidth,
            LINK_DESIGN.maxWidth
        ),
    };
}
