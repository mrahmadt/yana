import type { ModelChoices, ModelRef } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

// The models a signed-in person can choose, shared with the assistant's Model page.
export const useModelChoices = (enabled = true) =>
  useQuery({ queryKey: ['models'], queryFn: () => api<ModelChoices>('GET', '/api/models'), enabled });

// A model's name as its connection lists it, else its ID.
export const modelName = (choices: ModelChoices | undefined, ref: ModelRef) =>
  choices?.connections.find((item) => item.id === ref.connectionId)?.models.find((m) => m.id === ref.model)?.name ??
  ref.model;
