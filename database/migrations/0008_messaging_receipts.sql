CREATE TABLE public.chat_receipt (
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  user_id uuid NOT NULL,
  read_at timestamptz,
  PRIMARY KEY(message_id,user_id),
  FOREIGN KEY(conversation_id,message_id) REFERENCES public.chat_message(conversation_id,id) ON DELETE CASCADE,
  FOREIGN KEY(conversation_id,user_id) REFERENCES public.chat_member(conversation_id,user_id) ON DELETE CASCADE
);
