import { businessHours } from './businessHours';

export const timeZones = {
    "ET" : {
        hours: 7,
        minutes: 0,
    }
}

export const defaultOffset = timeZones[businessHours[1].timezone];
