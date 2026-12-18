export function findFirstCommentIndexAtOrAfterTime<T extends { displayTime: number }>(comments: readonly T[], time: number): number {
    let low = 0;
    let high = comments.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (comments[middle].displayTime < time) low = middle + 1;
        else high = middle;
    }
    return low;
}
