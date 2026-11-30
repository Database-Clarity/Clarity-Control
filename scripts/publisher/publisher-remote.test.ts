import { describe } from 'vitest';
import { registerPublisherContractTests } from './publisherContractTests.js';

describe('remote repository contract', () => registerPublisherContractTests('remote'));
