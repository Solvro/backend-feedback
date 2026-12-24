import { clsx, type ClassValue } from "clsx";

/** Our components never rely on overriding each other's classes, so nothing has to be merged. */
export const cn = (...values: ClassValue[]): string => clsx(values);
