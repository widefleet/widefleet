param location string = resourceGroup().location
@description('Public Azure DNS zone in this resource group.')
param dnsZone string
@description('Existing vault in this resource group with Azure RBAC enabled.')
param vaultName string
@description('Certificate covering widefleet.<zone> and *.apps.widefleet.<zone>.')
param certificateName string
param ownerEmail string
@description('Widefleet release number without a leading v.')
param version string
@secure()
@minLength(16)
param databasePassword string

var prefix = 'wf${uniqueString(resourceGroup().id)}'
var host = 'widefleet.${dnsZone}'
var nodeSubnet = resourceId('Microsoft.Network/virtualNetworks/subnets', prefix, 'nodes')

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: prefix
  location: location
  properties: {
    addressSpace: { addressPrefixes: ['10.42.0.0/16'] }
    subnets: [
      {
        name: 'nodes'
        properties: { addressPrefix: '10.42.0.0/20' }
      }
      {
        name: 'database'
        properties: {
          addressPrefix: '10.42.16.0/24'
          delegations: [
            {
              name: 'postgres'
              properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' }
            }
          ]
        }
      }
    ]
  }
}

resource databaseDns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${prefix}.private.postgres.database.azure.com'
  location: 'global'
}

resource link 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: databaseDns
  name: prefix
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: network.id }
  }
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: prefix
  location: location
  sku: { name: 'Standard_B2s', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: 'widefleet'
    administratorLoginPassword: databasePassword
    storage: { storageSizeGB: 32 }
    network: {
      delegatedSubnetResourceId: resourceId('Microsoft.Network/virtualNetworks/subnets', network.name, 'database')
      privateDnsZoneArmResourceId: databaseDns.id
      publicNetworkAccess: 'Disabled'
    }
  }
  dependsOn: [link]
}

resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: 'widefleet'
  properties: {}
}

resource storage 'Microsoft.Storage/storageAccounts@2025-01-01' = {
  name: prefix
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
  resource blobs 'blobServices' = {
    name: 'default'
    resource container 'containers' = {
      name: 'widefleet'
      properties: { publicAccess: 'None' }
    }
  }
}

resource clusterIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${prefix}-aks'
  location: location
}

resource networkRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: network
  name: guid(network.id, clusterIdentity.id)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: clusterIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      '4d97b98b-1d4f-4787-a291-c67834d212e7'
    )
  }
}

resource aks 'Microsoft.ContainerService/managedClusters@2026-06-01' = {
  name: prefix
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${clusterIdentity.id}': {} }
  }
  properties: {
    dnsPrefix: prefix
    enableRBAC: true
    agentPoolProfiles: [
      {
        name: 'system'
        count: 2
        mode: 'System'
        vmSize: 'Standard_D4s_v5'
        osType: 'Linux'
        type: 'VirtualMachineScaleSets'
        vnetSubnetID: nodeSubnet
      }
    ]
    networkProfile: {
      networkPlugin: 'azure'
      networkPluginMode: 'overlay'
      networkDataplane: 'cilium'
      networkPolicy: 'cilium'
      podCidr: '10.244.0.0/16'
      serviceCidr: '10.43.0.0/16'
      dnsServiceIP: '10.43.0.10'
    }
    oidcIssuerProfile: { enabled: true }
    securityProfile: { workloadIdentity: { enabled: true } }
    addonProfiles: {
      azureKeyvaultSecretsProvider: {
        enabled: true
        config: { enableSecretRotation: 'true' }
      }
    }
    ingressProfile: {
      gatewayAPI: { installation: 'Standard' }
      webAppRouting: {
        enabled: true
        nginx: { defaultIngressControllerType: 'None' }
        gatewayAPIImplementations: { appRoutingIstio: { mode: 'Enabled' } }
      }
    }
  }
  dependsOn: [networkRole]
}

var accounts = ['widefleet-storage', 'widefleet-tls']
resource identities 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = [
  for account in accounts: {
    name: '${prefix}-${account}'
    location: location
  }
]
resource credentials 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = [
  for (account, i) in accounts: {
    parent: identities[i]
    name: 'widefleet'
    properties: {
      audiences: ['api://AzureADTokenExchange']
      issuer: aks.properties.oidcIssuerProfile.issuerURL
      subject: 'system:serviceaccount:widefleet:${account}'
    }
  }
]

resource blobRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage::blobs::container
  name: guid(storage.id, identities[0].id)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: identities[0].properties.principalId
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
    )
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = { name: vaultName }
resource certificate 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: certificateName
}
resource certificateRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: certificate
  name: guid(certificate.id, identities[1].id)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: identities[1].properties.principalId
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      '4633458b-17de-408a-b874-0445c86b69e6'
    )
  }
}

resource installer 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${prefix}-installer'
  location: location
}
resource installerRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: aks
  name: guid(aks.id, installer.id)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: installer.properties.principalId
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      '0ab0b1a8-8aac-4efd-b8c2-3ee1fb270be8'
    )
  }
}

resource install 'Microsoft.Resources/deploymentScripts@2023-08-01' = {
  name: '${prefix}-install'
  kind: 'AzureCLI'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${installer.id}': {} }
  }
  properties: {
    azCliVersion: '2.82.0'
    retentionInterval: 'P1D'
    timeout: 'PT45M'
    cleanupPreference: 'Always'
    forceUpdateTag: version
    environmentVariables: [
      { name: 'GROUP', value: resourceGroup().name }
      { name: 'CLUSTER', value: aks.name }
      { name: 'VERSION', value: version }
      { name: 'PLATFORM_HOST', value: host }
      { name: 'OWNER_EMAIL', value: ownerEmail }
      { name: 'STORAGE_CLIENT_ID', value: identities[0].properties.clientId }
      { name: 'AZURE_ACCOUNT', value: storage.name }
      { name: 'STORAGE_NAME', value: storage::blobs::container.name }
      { name: 'TLS_CLIENT_ID', value: identities[1].properties.clientId }
      { name: 'CERT_URI', value: '${vault.properties.vaultUri}certificates/${certificateName}' }
      {
        name: 'DATABASE_URL'
        secureValue: 'postgres://widefleet:${uriComponent(databasePassword)}@${postgres.properties.fullyQualifiedDomainName}:5432/${database.name}?sslmode=verify-full'
      }
    ]
    scriptContent: loadTextContent('launch.sh')
  }
  dependsOn: [credentials, blobRole, certificateRole, installerRole]
}

resource zone 'Microsoft.Network/dnsZones@2018-05-01' existing = { name: dnsZone }
resource records 'Microsoft.Network/dnsZones/A@2018-05-01' = [
  for record in ['widefleet', '*.apps.widefleet']: {
    name: record
    parent: zone
    properties: {
      TTL: 300
      ARecords: [{ ipv4Address: install.properties.outputs.ip }]
    }
  }
]

output platformUrl string = 'https://${host}'
