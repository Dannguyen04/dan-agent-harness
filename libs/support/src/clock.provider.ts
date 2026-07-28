import { Injectable } from "@nestjs/common";
import type { Clock } from "@harness/core";

@Injectable()
export class SystemClock implements Clock {
    now(): number {
        return Date.now();
    }
}
