# syntax=docker/dockerfile:1
ARG PACK_IMAGE
FROM ${PACK_IMAGE}

USER postgres
RUN --network=none --mount=type=bind,source=input,target=/input,readonly sh /input/init.sh

USER root
RUN grep -qx 'host all all all reject' /var/pack-hba.conf \
    && sed -i '/^host all all all reject$/i host demo_synapse_transition_preview synapse_transition_api 127.0.0.1/32 scram-sha-256' /var/pack-hba.conf
USER postgres
