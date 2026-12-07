import { describe } from 'vitest';
import { registerPublisherContractTests } from './publisherContractTests.js';

describe('remote repository contract (part 3/3)', () =>
  registerPublisherContractTests('remote', 2, 3));
