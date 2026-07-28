export const HARNESS_TOOL = Symbol("HARNESS_TOOL");

export const HarnessTool = (): ClassDecorator => (target) => {
    Reflect.defineMetadata(HARNESS_TOOL, true, target);
};
