export interface HonorTeam {
    name: string;
    captain: string;
    members: string[];
}
export interface HonorEdition {
    edition: number;
    mode: string;
    champion: HonorTeam;
    runnerUp: HonorTeam;
}
type ValidationResult = {
    data: HonorEdition;
    error?: never;
} | {
    error: string;
    data?: never;
};
export declare function validateHonorEdition(body: unknown): ValidationResult;
export declare function parseHonorId(value: unknown): number | null;
export {};
//# sourceMappingURL=champions.d.ts.map