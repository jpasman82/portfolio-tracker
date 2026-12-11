import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebase/config';
import { createSessionRead } from './sessionRead';

const positions = createSessionRead(() => getDocs(collection(db, 'brokerPositions')), 30_000);

export const readBrokerPositions = positions.read;
export const invalidateBrokerPositions = positions.invalidate;
